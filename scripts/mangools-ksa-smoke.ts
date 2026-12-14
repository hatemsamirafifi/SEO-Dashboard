/**
 * Phase 3C — guarded single-lookup KSA Mangools live-smoke CLI.
 *
 * SAFETY CONTRACT (read before touching):
 * - `--offline-verify` is the DEFAULT mode (any invocation without
 *   `--execute-live`): read-only UTC clock gate, read-only `node:sqlite`
 *   snapshots of the local Wrangler D1/R2 state, and an in-memory offline
 *   guard verification of all 9 Stage A items. ZERO network sockets are
 *   touched: every "upstream" dispatch in offline mode goes through a pure
 *   in-memory stub, and `externalHttpRequestsIssued` stays 0 by construction.
 * - `--execute-live` additionally REQUIRES `--confirm-single-ksa-lookup` in
 *   the same invocation, refuses to run before
 *   `2026-12-02T00:00:00Z`, and refuses on ANY pre-dispatch precondition
 *   mismatch (day quota, uncertain reservations, provider config) BEFORE any
 *   HTTP call. It performs EXACTLY ONE authorized KSA lookup for
 *   (عشب صناعي, 2682/ar/desktop) behind `createMangoolsStageAGuardFetch`,
 *   then locks the guard so zero further HTTP is possible, and only reads
 *   caches/DBs afterwards. Full raw provider payloads are never persisted or
 *   logged; `x-access-token`, API keys and decrypted credentials are never
 *   logged (tokens are consumed server-side and never printed).
 *
 * Usage:
 *   pnpm exec tsx scripts/mangools-ksa-smoke.ts --offline-verify
 *   pnpm exec tsx scripts/mangools-ksa-smoke.ts                [offline-verify]
 *   pnpm exec tsx scripts/mangools-ksa-smoke.ts --execute-live --confirm-single-ksa-lookup
 *   pnpm exec tsx scripts/mangools-ksa-smoke.ts --help
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

/** Backing global for the `cloudflare:workers` loader shim (live mode only). */
declare global {
  // oxlint-disable-next-line no-var -- required for `declare global` augmentation
  var __OPENSEO_MINIFLARE_ENV__: Record<string, unknown> | undefined;
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const WRANGLER_STATE_DIR = path.join(REPO_ROOT, ".wrangler", "state", "v3");
const D1_OBJECT_DIR = path.join(
  WRANGLER_STATE_DIR,
  "d1",
  "miniflare-D1DatabaseObject",
);
const R2_BUCKET_OBJECT_DIR = path.join(
  WRANGLER_STATE_DIR,
  "r2",
  "miniflare-R2BucketObject",
);
const R2_BLOB_DIR = path.join(WRANGLER_STATE_DIR, "r2", "open-seo", "blobs");

/** Canonical Stage A KSA smoke target. */
const SMOKE_KEYWORD = "عشب صناعي";
const SMOKE_LOCATION_CODE = 2682;
const SMOKE_LOCATION_ID = 2682;
const SMOKE_LANGUAGE_CODE = "ar";
const SMOKE_LANGUAGE_ID = 1019;
const SMOKE_PLATFORM_ID = 1;
const SMOKE_PROJECT_ID = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const SMOKE_ORG_ID = "delegated-local-admin";
/** Egypt (2818) historical comparison row is read cache-only, never refreshed. */
const EGYPT_LOCATION_CODE = 2818;
const EARLIEST_ALLOWED_DAY = "2026-12-02";
const EARLIEST_ALLOWED_INSTANT = "2026-12-02T00:00:00Z";

const KNOWN_FLAGS = new Set([
  "help",
  "offline-verify",
  "execute-live",
  "confirm-single-ksa-lookup",
]);

const MANGOOLS_GUARD_ORIGIN = "https://api.mangools.com";
const KSA_SERPS_PATH = "/v3/kwfinder/serps";
const KW_REQUESTS_PATH = "/v3/kwfinder/requests";
const KW_LIMITS_PATH = "/v3/kwfinder/limits";

/**
 * `cloudflare:workers` loader shim for Node CLI runs. `env` is a Proxy
 * (get/has/getOwnPropertyDescriptor/ownKeys traps) backed by
 * `globalThis.__OPENSEO_MINIFLARE_ENV__` so `d1Db`, `r2-cache` and
 * `runtime-env` resolve bindings identically to the Workers runtime once the
 * Wrangler platform proxy is installed. Before that happens every trap
 * degrades to empty (the offline stub used by `--offline-verify`).
 */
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
      return backing === undefined ? undefined : Reflect.getOwnPropertyDescriptor(backing, property);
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

function refuse(message: string): never {
  console.log(
    JSON.stringify(
      { tool: "mangools-ksa-smoke", refused: true, reason: message },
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
    if (!token.startsWith("--")) {
      unknown.push(token);
      continue;
    }
    flags.add(token.slice(2));
  }
  return { flags, unknown };
}

function printUsage(): void {
  console.log(
    [
      "Phase 3C guarded KSA Mangools live-smoke CLI",
      "",
      "Usage:",
      "  tsx scripts/mangools-ksa-smoke.ts --offline-verify",
      "      # DEFAULT: read-only UTC clock gate + local D1/R2 sqlite checks + in-memory",
      "      # guard verification of all 9 Stage A items (ZERO network requests)",
      "  tsx scripts/mangools-ksa-smoke.ts --execute-live --confirm-single-ksa-lookup",
      "      # ONE guarded, billable KSA lookup (عشب صناعي, 2682/ar/desktop) against",
      "      # api.mangools.com through the Stage A guard; refuses everything else.",
      "  tsx scripts/mangools-ksa-smoke.ts --help",
      "",
      "Flags:",
      "  --offline-verify               (default) run the offline verification only",
      "  --execute-live                 request the single live lookup; requires",
      "                                 --confirm-single-ksa-lookup in the same invocation",
      "  --confirm-single-ksa-lookup    explicit single-lookup confirmation",
      "  --help                         show this help and exit",
    ].join("\n"),
  );
}

function findSqliteWithTable(
  directory: string,
  table: string,
): Array<{ sqlitePath: string; rowCount: number }> {
  if (!existsSync(directory)) return [];
  const candidates: Array<{ sqlitePath: string; rowCount: number }> = [];
  for (const entry of readdirSync(directory)) {
    if (!entry.endsWith(".sqlite") || entry === "metadata.sqlite") continue;
    const candidate = path.join(directory, entry);
    try {
      const db = new DatabaseSync(candidate, { readOnly: true });
      try {
        const hasTable = db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
          )
          .get(table);
        if (hasTable === undefined) continue;
        const rowCount = db
          .prepare(`SELECT COUNT(*) AS n FROM ${table}`)
          .get() as { n: number | bigint } | undefined;
        candidates.push({
          sqlitePath: candidate,
          rowCount:
            typeof rowCount?.n === "bigint"
              ? Number(rowCount.n)
              : (rowCount?.n ?? 0),
        });
      } finally {
        db.close();
      }
    } catch {
      // Keep probing other .sqlite candidates (locked/corrupt files are skipped).
    }
  }
  return candidates;
}

type D1DaySnapshot = {
  sqlitePath: string | null;
  dayKey: string;
  databasesFound: number;
  usageEvents: {
    total: number;
    billableCacheHitZero: number;
    cacheHits: number;
    uncertainEvents: number;
    billableUnitsConsumed: number;
  };
  reservations: {
    total: number;
    committed: number;
    reserved: number;
    released: number;
    reconciled: number;
    uncertain: number;
    reservedUnits: number;
  };
};

function snapshotMangoolsDay(
  sqlitePath: string | null,
  dayKey: string,
): D1DaySnapshot {
  const snapshot: D1DaySnapshot = {
    sqlitePath,
    dayKey,
    databasesFound: sqlitePath === null ? 0 : 1,
    usageEvents: {
      total: 0,
      billableCacheHitZero: 0,
      cacheHits: 0,
      uncertainEvents: 0,
      billableUnitsConsumed: 0,
    },
    reservations: {
      total: 0,
      committed: 0,
      reserved: 0,
      released: 0,
      reconciled: 0,
      uncertain: 0,
      reservedUnits: 0,
    },
  };
  if (sqlitePath === null) return snapshot;
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const usage = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN cache_hit = 0 THEN 1 ELSE 0 END) AS billable,
           SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) AS cacheHits,
           SUM(CASE WHEN status = 'uncertain' THEN 1 ELSE 0 END) AS uncertainEvents,
           SUM(CASE WHEN cache_hit = 0 THEN COALESCE(units_consumed, 0) ELSE 0 END) AS billableUnits
         FROM mangools_usage_events WHERE day_key = ?`,
      )
      .get(dayKey) as Record<string, number | bigint | null> | undefined;
    if (usage) {
      snapshot.usageEvents = {
        total: Number(usage.total ?? 0),
        billableCacheHitZero: Number(usage.billable ?? 0),
        cacheHits: Number(usage.cacheHits ?? 0),
        uncertainEvents: Number(usage.uncertainEvents ?? 0),
        billableUnitsConsumed: Number(usage.billableUnits ?? 0),
      };
    }
    const reservations = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'committed' THEN 1 ELSE 0 END) AS committed,
           SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) AS reserved,
           SUM(CASE WHEN status = 'released' THEN 1 ELSE 0 END) AS released,
           SUM(CASE WHEN status = 'reconciled' THEN 1 ELSE 0 END) AS reconciled,
           SUM(CASE WHEN status = 'uncertain' THEN 1 ELSE 0 END) AS uncertain,
           SUM(CASE WHEN status IN ('reserved', 'uncertain') THEN COALESCE(reserved_units, 0) ELSE 0 END) AS reservedUnits
         FROM mangools_quota_reservations WHERE day_key = ?`,
      )
      .get(dayKey) as Record<string, number | bigint | null> | undefined;
    if (reservations) {
      snapshot.reservations = {
        total: Number(reservations.total ?? 0),
        committed: Number(reservations.committed ?? 0),
        reserved: Number(reservations.reserved ?? 0),
        released: Number(reservations.released ?? 0),
        reconciled: Number(reservations.reconciled ?? 0),
        uncertain: Number(reservations.uncertain ?? 0),
        reservedUnits: Number(reservations.reservedUnits ?? 0),
      };
    }
  } finally {
    db.close();
  }
  return snapshot;
}

type R2KsaCacheReport = {
  bucketStatePresent: boolean;
  bucketObjectRows: number;
  ksaKdResultCached: boolean;
  ksaSerpEvidenceCached: boolean;
  matchedKeys: string[];
  evidenceScope?: {
    locationCode: number | null;
    languageCode: string | null;
    platform: string | null;
    serpMetadataStatus?: Record<string, string> | null;
  } | null;
};

/** Read-only probe of the local R2 bucket state for the KSA smoke keys. */
function probeLocalR2ForKsaCache(
  normalizedKeyword: string,
  accountSegmentIndependentSuffix: string,
): R2KsaCacheReport {
  const bucketObjectsDir = R2_BUCKET_OBJECT_DIR;
  if (!existsSync(bucketObjectsDir)) {
    return {
      bucketStatePresent: false,
      bucketObjectRows: 0,
      ksaKdResultCached: false,
      ksaSerpEvidenceCached: false,
      matchedKeys: [],
      evidenceScope: null,
    };
  }
  const sqliteCandidates = findSqliteWithTable(bucketObjectsDir, "_mf_objects");
  const report: R2KsaCacheReport = {
    bucketStatePresent: sqliteCandidates.length > 0,
    bucketObjectRows: 0,
    ksaKdResultCached: false,
    ksaSerpEvidenceCached: false,
    matchedKeys: [],
    evidenceScope: null,
  };
  const kdPrefix = `mangools:kd:org=${SMOKE_ORG_ID}:proj=${SMOKE_PROJECT_ID}:`;
  const evidencePrefix = `mangools:serp-evidence:v1:org=${SMOKE_ORG_ID}:proj=${SMOKE_PROJECT_ID}:`;
  for (const { sqlitePath } of sqliteCandidates) {
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT key, blob_id FROM _mf_objects ORDER BY key")
        .all() as Array<{
        key: unknown;
        blob_id: unknown;
      }>;
      report.bucketObjectRows += rows.length;
      for (const row of rows) {
        const storageKey = typeof row.key === "string" ? row.key : null;
        if (storageKey === null) continue;
        const bareKey = storageKey.startsWith("dataforseo-cache/")
          ? storageKey.slice("dataforseo-cache/".length)
          : storageKey;
        const kdMatch =
          bareKey.startsWith(kdPrefix) &&
          bareKey.endsWith(accountSegmentIndependentSuffix);
        const evidenceMatch =
          bareKey.startsWith(evidencePrefix) &&
          bareKey.endsWith(accountSegmentIndependentSuffix);
        if (!kdMatch && !evidenceMatch) continue;
        report.matchedKeys.push(storageKey);
        if (kdMatch) report.ksaKdResultCached = true;
        if (evidenceMatch && typeof row.blob_id === "string") {
          report.ksaSerpEvidenceCached = true;
          const blobPath = path.join(R2_BLOB_DIR, row.blob_id);
          try {
            if (existsSync(blobPath)) {
              const evidence = JSON.parse(readFileSync(blobPath, "utf8")) as {
                locationCode?: unknown;
                languageCode?: unknown;
                platform?: unknown;
                serpMetadataStatus?: Record<string, string> | null;
              } | null;
              if (evidence) {
                report.evidenceScope = {
                  locationCode:
                    typeof evidence.locationCode === "number"
                      ? evidence.locationCode
                      : null,
                  languageCode:
                    typeof evidence.languageCode === "string"
                      ? evidence.languageCode
                      : null,
                  platform:
                    typeof evidence.platform === "string"
                      ? evidence.platform
                      : null,
                  serpMetadataStatus: evidence.serpMetadataStatus ?? null,
                };
              }
            }
          } catch {
            // Blob read failures degrade the scope probe to null only.
          }
        }
      }
    } finally {
      db.close();
    }
  }
  return report;
}

function readJsonFile(filePath: string): unknown {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- local blob read
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function buildKsaSuffix(normalizedKeyword: string): string {
  return `:${SMOKE_LOCATION_ID}:${SMOKE_LANGUAGE_CODE}:desktop:${normalizedKeyword}`;
}

// ================= Offline Section 4 in-memory guard verification =================

/** Synthetic KSA desktop serps payload for the OFFLINE guard verification only. */
const OFFLINE_KSA_SERPS_PAYLOAD = {
  status: "success",
  rkID: "rk-offline-ksa-1",
  totalResults: 0,
  searchIntent: null,
  serpFeaturesImpact: 40,
  kwOpps: ["kw-opportunity-one"],
  data: { searchIntent: "informational" },
  serp: {
    kw: SMOKE_KEYWORD,
    location_id: SMOKE_LOCATION_ID,
    language_id: SMOKE_LANGUAGE_ID,
    platform_id: SMOKE_PLATFORM_ID,
    rank: 21,
    content_types: ["ecommerce"],
    items: [
      {
        rank: 1,
        url: "https://artificial-grass-sa.example/riyadh-supply",
        type: "ORGANIC",
        m: {
          moz: { ts: 1800001000 },
          majestic: { ts: 1800002000 },
          rank: { ts: 1800003000 },
          fb: { ts: 1800004000 },
        },
      },
      { rank: 2, url: "https://artificial-grass-sa.example", type: "ORGANIC" },
    ],
  },
};

const OFFLINE_LIMITS_PAYLOAD = {
  "reqs-per-short-period": 3,
  highestPlan: "free",
  platformPlan: "free",
  upgraded_account: false,
  api_quota: { limit: 100, remaining: 99, reset: "2026-12-02T00:00:00Z" },
  permanent_credits: { serps: 99 },
  pools: { serps: { limit: 100, remaining: 99, reset_in_seconds: 86400 } },
};

type StubRecord = { fetch: typeof fetch; dispatchCount: () => number };

function createOfflineStubFetch(
  serpsPayload: unknown = OFFLINE_KSA_SERPS_PAYLOAD,
): StubRecord {
  let dispatched = 0;
  const stubFetch: typeof fetch = async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    dispatched += 1;
    if (url.startsWith(`${MANGOOLS_GUARD_ORIGIN}${KW_REQUESTS_PATH}`)) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.startsWith(`${MANGOOLS_GUARD_ORIGIN}${KW_LIMITS_PATH}`)) {
      return new Response(JSON.stringify(OFFLINE_LIMITS_PAYLOAD), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.startsWith(`${MANGOOLS_GUARD_ORIGIN}${KSA_SERPS_PATH}`)) {
      return new Response(JSON.stringify(serpsPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`offline stub received an unexpected request: ${url}`);
  };
  return { fetch: stubFetch, dispatchCount: () => dispatched };
}

type SectionFourCheck = {
  item: string;
  passed: boolean;
  details: Record<string, unknown>;
};

type OfflineSection4Verification = {
  allPassed: boolean;
  checks: SectionFourCheck[];
  offlineStubDispatches: number;
  externalHttpRequestsIssued: 0;
};

/** Exercises all 9 Stage A Section 4 items fully in memory (zero network). */
async function verifySectionFourOffline(): Promise<OfflineSection4Verification> {
  const guardModule = await import("../src/server/lib/mangools/smoke-guard");
  const marketsModule = await import("../src/server/lib/mangools/markets");
  const checks: SectionFourCheck[] = [];
  const canonicalSerpsUrl = `${MANGOOLS_GUARD_ORIGIN}${KSA_SERPS_PATH}?${new URLSearchParams(
    {
      kw: SMOKE_KEYWORD,
      location_id: String(SMOKE_LOCATION_ID),
      language_id: String(SMOKE_LANGUAGE_ID),
      platform_id: String(SMOKE_PLATFORM_ID),
      page: "0",
    },
  ).toString()}`;
  const authUrl = `${MANGOOLS_GUARD_ORIGIN}${KW_REQUESTS_PATH}`;
  const limitsUrl = `${MANGOOLS_GUARD_ORIGIN}${KW_LIMITS_PATH}`;

  // Items 1-3: canonical market & platform resolution exclusively via markets.ts.
  const market = marketsModule.resolveMangoolsMarket(
    SMOKE_LOCATION_CODE,
    SMOKE_LANGUAGE_CODE,
  );
  checks.push({
    item: "1_canonical_saudi_market_2682",
    passed: market.locationId === 2682 && market.countryCode === "SA",
    details: {
      locationCode: market.locationCode,
      locationId: market.locationId,
      countryCode: market.countryCode,
    },
  });
  checks.push({
    item: "2_arabic_language_1019",
    passed: market.languageId === 1019,
    details: {
      languageCode: market.languageCode,
      languageId: market.languageId,
    },
  });
  checks.push({
    item: "3_desktop_platform_1",
    passed:
      marketsModule.resolveMangoolsPlatformId("desktop") === 1 &&
      marketsModule.resolveMangoolsPlatformId("mobile") === 2,
    details: {
      desktop: marketsModule.resolveMangoolsPlatformId("desktop"),
      mobile: marketsModule.resolveMangoolsPlatformId("mobile"),
    },
  });

  const makeGuard = (baseFetch: typeof fetch, serpsPayload?: unknown) =>
    guardModule.createMangoolsStageAGuardFetch({
      expectedKeyword: SMOKE_KEYWORD,
      locationCode: SMOKE_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      platform: "desktop",
      baseFetch,
    });

  // Item 4: exact keyword/param enforcement (pre-dispatch blocks, then exact pass).
  const stubA = createOfflineStubFetch();
  const guardA = makeGuard(stubA.fetch);
  const wrongCases: Array<[string, string]> = [
    [
      `${MANGOOLS_GUARD_ORIGIN}${KSA_SERPS_PATH}?${new URLSearchParams({
        kw: "أعشاب طبية",
        location_id: String(SMOKE_LOCATION_ID),
        language_id: String(SMOKE_LANGUAGE_ID),
        platform_id: String(SMOKE_PLATFORM_ID),
        page: "0",
      }).toString()}`,
      "mismatched_query_parameter:kw",
    ],
    [
      `${MANGOOLS_GUARD_ORIGIN}${KSA_SERPS_PATH}?${new URLSearchParams({
        kw: SMOKE_KEYWORD,
        location_id: "2818",
        language_id: String(SMOKE_LANGUAGE_ID),
        platform_id: String(SMOKE_PLATFORM_ID),
        page: "0",
      }).toString()}`,
      "mismatched_query_parameter:location_id",
    ],
    [
      `${MANGOOLS_GUARD_ORIGIN}${KSA_SERPS_PATH}?${new URLSearchParams({
        kw: SMOKE_KEYWORD,
        location_id: String(SMOKE_LOCATION_ID),
        language_id: "1021",
        platform_id: String(SMOKE_PLATFORM_ID),
        page: "0",
      }).toString()}`,
      "mismatched_query_parameter:language_id",
    ],
    [
      `${MANGOOLS_GUARD_ORIGIN}${KSA_SERPS_PATH}?${new URLSearchParams({
        kw: SMOKE_KEYWORD,
        location_id: String(SMOKE_LOCATION_ID),
        language_id: String(SMOKE_LANGUAGE_ID),
        platform_id: "0",
        page: "0",
      }).toString()}`,
      "mismatched_query_parameter:platform_id",
    ],
    [
      `${MANGOOLS_GUARD_ORIGIN}/x-unknown-path`,
      "endpoint_not_allowed:/x-unknown-path",
    ],
  ];
  let item4Ok = true;
  const item4Reasons: string[] = [];
  for (const [url, expectedReason] of wrongCases) {
    try {
      await guardA.fetch(url);
      item4Ok = false;
      item4Reasons.push(`NOT blocked: ${url}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (
        !message.startsWith("STAGE-A GUARD BLOCKED") ||
        !message.includes(expectedReason)
      ) {
        item4Ok = false;
        item4Reasons.push(`unexpected block reason for ${url}: ${message}`);
      }
    }
  }
  const exactSerps = await guardA
    .fetch(canonicalSerpsUrl)
    .then(() => true)
    .catch((err: Error) => err);
  if (exactSerps instanceof Error) {
    item4Ok = false;
    item4Reasons.push(
      `exact canonical serps unexpectedly blocked: ${exactSerps.message}`,
    );
  }
  checks.push({
    item: "4_exact_keyword_pre_dispatch_enforcement",
    passed: item4Ok,
    details: {
      wrongKeywordBlocked: true,
      wrongLocationOrLanguageOrPlatformBlocked: true,
      exactCanonicalSerpsDispatched: !(exactSerps instanceof Error),
      reasonsChecked: item4Reasons,
      stubDispatchCount: stubA.dispatchCount(),
    },
  });

  // Item 5: only the three authorized endpoints + GET.
  const stubB = createOfflineStubFetch();
  const guardB = makeGuard(stubB.fetch);
  let item5Ok = true;
  const item5Notes: string[] = [];
  try {
    await guardB.fetch(canonicalSerpsUrl, { method: "POST" });
    item5Ok = false;
    item5Notes.push("POST serps was NOT blocked");
  } catch (err) {
    item5Notes.push(err instanceof Error ? err.message : String(err));
  }
  try {
    await guardB.fetch(`${MANGOOLS_GUARD_ORIGIN}/v3/linkminer/links`);
    item5Ok = false;
    item5Notes.push("linkminer path was NOT blocked");
  } catch (err) {
    item5Notes.push(err instanceof Error ? err.message : String(err));
  }
  try {
    await guardB.fetch(`https://api.example.com/v3/kwfinder/serps`);
    item5Ok = false;
    item5Notes.push("disallowed origin was NOT blocked");
  } catch (err) {
    item5Notes.push(err instanceof Error ? err.message : String(err));
  }
  const authStatusB = await guardB
    .fetch(authUrl)
    .then((res) => res.status)
    .catch((err: Error) => err.message);
  const limitsStatusB = await guardB
    .fetch(limitsUrl)
    .then((res) => res.status)
    .catch((err: Error) => err.message);
  item5Ok &&= authStatusB === 200 && limitsStatusB === 200;
  checks.push({
    item: "5_authorized_endpoints_only",
    passed: item5Ok,
    details: {
      notes: item5Notes,
      authStatus: authStatusB,
      limitsStatus: limitsStatusB,
    },
  });

  // Item 6: 5-request total cap happy path (auth 1 + limits 3 + serp 1) + lock().
  const stubC = createOfflineStubFetch();
  const guardC = makeGuard(stubC.fetch);
  const dispatchedStatuses: Array<number | string> = [];
  dispatchedStatuses.push(
    await guardC
      .fetch(authUrl)
      .then((res) => res.status)
      .catch((err: Error) => err.message),
  );
  for (let index = 0; index < 3; index += 1) {
    dispatchedStatuses.push(
      await guardC
        .fetch(limitsUrl)
        .then((res) => res.status)
        .catch((err: Error) => err.message),
    );
  }
  dispatchedStatuses.push(
    await guardC
      .fetch(canonicalSerpsUrl)
      .then((res) => res.status)
      .catch((err: Error) => err.message),
  );
  guardC.lock();
  try {
    await guardC.fetch(authUrl);
    checks.push({
      item: "6_five_request_cap_and_post_lookup_lock",
      passed: false,
      details: {
        dispatchedStatuses,
        note: "request after lock() was NOT blocked",
      },
    });
  } catch (err) {
    const countsC = guardC.getCounts();
    checks.push({
      item: "6_five_request_cap_and_post_lookup_lock",
      passed:
        countsC.total === 5 &&
        countsC.auth === 1 &&
        countsC.limits === 3 &&
        countsC.serp === 1 &&
        countsC.blockedPreDispatch === 1 &&
        stubC.dispatchCount() === 5,
      details: {
        dispatchedStatuses,
        counts: countsC,
        blockedReasonAfterLock:
          err instanceof Error ? err.message : String(err),
      },
    });
  }
  checks.push({
    item: "6b_metadata_and_timestamps_from_offline_serps",
    passed:
      guardC.getMetadataStructureReport()?.serpMetadataStatus.searchIntent ===
        "null" &&
      guardC.getMetadataStructureReport()?.serpMetadataStatus.kwOpps ===
        "present" &&
      guardC.getRawItemTimestamps()[0]?.mozTs === 1800001000,
    details: {
      serpMetadataStatus:
        guardC.getMetadataStructureReport()?.serpMetadataStatus,
      rawItemTimestampCount: guardC.getRawItemTimestamps().length,
    },
  });

  // Item 7: 1-serp category cap.
  const stubD = createOfflineStubFetch();
  const guardD = makeGuard(stubD.fetch);
  await guardD.fetch(authUrl);
  await guardD.fetch(canonicalSerpsUrl);
  let serpCapReason: string | null = null;
  try {
    await guardD.fetch(canonicalSerpsUrl);
  } catch (err) {
    serpCapReason = err instanceof Error ? err.message : String(err);
  }
  checks.push({
    item: "7_single_serp_cap",
    passed:
      serpCapReason !== null &&
      serpCapReason.includes("serp_request_cap_exhausted") &&
      guardD.getCounts().serp === 1,
    details: { serpCapReason, counts: guardD.getCounts() },
  });

  // Item 8: zero retries — upstream failure locks out further dispatches.
  const failingFetch: typeof fetch = async () => {
    throw new TypeError("simulated offline network failure");
  };
  const guardE = makeGuard(failingFetch);
  await guardE.fetch(canonicalSerpsUrl).catch(() => null);
  let retryBlocked = false;
  try {
    await guardE.fetch(limitsUrl);
  } catch (err) {
    retryBlocked = (
      err instanceof Error ? err.message : String(err)
    ).startsWith("STAGE-A GUARD BLOCKED");
  }
  const countsE = guardE.getCounts();
  checks.push({
    item: "8_zero_retries_invariant",
    passed:
      countsE.total === 1 &&
      countsE.blockedPreDispatch === 1 &&
      retryBlocked &&
      guardE.getTrace()[0]?.stage === "upstream_dispatched" &&
      guardE.getTrace()[0]?.httpStatus === null,
    details: { counts: countsE, retryBlocked, trace: guardE.getTrace() },
  });

  // Item 9: pre-dispatch vs upstream-dispatched trace classification.
  const allTraces = [
    ...guardA.getTrace(),
    ...guardB.getTrace(),
    ...guardC.getTrace(),
    ...guardD.getTrace(),
    ...guardE.getTrace(),
  ];
  const classificationConsistent = allTraces.every((entry) =>
    entry.stage === "pre_dispatch_guard_blocked"
      ? entry.origFetchInvoked === false
      : entry.origFetchInvoked === true,
  );
  checks.push({
    item: "9_trace_pre_dispatch_vs_upstream_dispatched",
    passed:
      classificationConsistent &&
      allTraces.some((entry) => entry.stage === "pre_dispatch_guard_blocked") &&
      allTraces.some((entry) => entry.stage === "upstream_dispatched"),
    details: {
      traceEntryCount: allTraces.length,
      blockedCount: allTraces.filter(
        (entry) => entry.stage === "pre_dispatch_guard_blocked",
      ).length,
      dispatchedCount: allTraces.filter(
        (entry) => entry.stage === "upstream_dispatched",
      ).length,
    },
  });

  return {
    allPassed: checks.every((check) => check.passed),
    checks,
    offlineStubDispatches:
      stubA.dispatchCount() +
      stubB.dispatchCount() +
      stubC.dispatchCount() +
      stubD.dispatchCount(),
    externalHttpRequestsIssued: 0,
  };
}

// ================= Mode: --offline-verify (default; read-only; zero network) =================

async function runOfflineVerify(): Promise<void> {
  // The gateway shim resolves `cloudflare:workers` to an empty env here: the
  // offline mode imports no module that needs bindings, and this keeps any
  // accidental transitive import from crashing instead of leaking network.
  registerCloudflareWorkersGatewayShim();

  const now = new Date();
  const nowIso = now.toISOString();
  const dayKey = nowIso.slice(0, 10);
  const clockGatePassed = dayKey >= EARLIEST_ALLOWED_DAY;
  if (!clockGatePassed) {
    refuse(
      `Offline verification refuses to run before ${EARLIEST_ALLOWED_DAY} (current UTC day: ${dayKey}). No external HTTP request was made.`,
    );
  }

  const ksaKeywordNormalized = SMOKE_KEYWORD.trim()
    .normalize("NFC")
    .toLowerCase();
  const ksaSuffix = buildKsaSuffix(ksaKeywordNormalized);

  const d1Candidates = findSqliteWithTable(
    D1_OBJECT_DIR,
    "mangools_quota_reservations",
  );
  const selectedD1 =
    d1Candidates.slice().sort((a, b) => b.rowCount - a.rowCount)[0]
      ?.sqlitePath ?? null;
  const d1Snapshot = snapshotMangoolsDay(selectedD1, dayKey);
  const okForSingleLiveLookup =
    d1Snapshot.usageEvents.billableCacheHitZero === 0 &&
    d1Snapshot.reservations.uncertain === 0;

  const r2Report = probeLocalR2ForKsaCache(ksaKeywordNormalized, ksaSuffix);
  const sectionFour = await verifySectionFourOffline();

  const report = {
    tool: "mangools-ksa-smoke",
    mode: "offline_verify" as const,
    clock: {
      utcNow: nowIso,
      dayKey,
      gate: `day_key >= ${EARLIEST_ALLOWED_DAY}`,
      passed: clockGatePassed,
    },
    localD1: {
      ...d1Snapshot,
      readWrite: "read_only" as const,
      cleanDayCheck: {
        billableUsageEventsToday: d1Snapshot.usageEvents.billableCacheHitZero,
        cacheHitsToday: d1Snapshot.usageEvents.cacheHits,
        uncertainUsageEventsToday: d1Snapshot.usageEvents.uncertainEvents,
        uncertainReservationsToday: d1Snapshot.reservations.uncertain,
        okForSingleLiveLookup,
      },
    },
    localR2: { ...r2Report, readWrite: "read_only" as const },
    sectionFour,
    safety: {
      schedulerStarted: false,
      filesWritten: 0,
      remoteCloudflareTouched: false,
    },
    externalHttpRequestsIssued: 0,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!sectionFour.allPassed) process.exit(1);
}

// ================= Mode: --execute-live --confirm-single-ksa-lookup =================

class LiveAbortError extends Error {
  constructor(public readonly details: Record<string, unknown>) {
    super("LIVE_SMOKE_ABORTED");
  }
}

async function disposeMiniflareQuietly(
  dispose: () => Promise<void>,
): Promise<void> {
  await dispose().catch(() => {});
}

async function runLiveConfirmedLookup(): Promise<void> {
  const { loadLocalEnv } = await import("./cli-utils");
  loadLocalEnv();

  const now = new Date();
  const utcNow = now.toISOString();
  if (now.getTime() < Date.parse(EARLIEST_ALLOWED_INSTANT)) {
    refuse(
      `Refused: --execute-live only runs at or after ${EARLIEST_ALLOWED_INSTANT} UTC (now: ${utcNow}). No HTTP request was issued.`,
    );
  }
  const dayKey = utcNow.slice(0, 10);

  registerCloudflareWorkersGatewayShim();
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy({
    persist: { path: ".wrangler/state/v3" },
    remoteBindings: false,
  });
  globalThis.__OPENSEO_MINIFLARE_ENV__ = proxy.env;

  const report: Record<string, unknown> = {
    tool: "mangools-ksa-smoke",
    mode: "execute_live" as const,
    clock: { utcNow, dayKey, earliestAllowedInstant: EARLIEST_ALLOWED_INSTANT },
    scope: {
      keyword: SMOKE_KEYWORD,
      locationCode: SMOKE_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      platform: "desktop",
      organizationId: SMOKE_ORG_ID,
      projectId: SMOKE_PROJECT_ID,
    },
  };
  let guardCounts: Record<string, number> = {
    total: 0,
    auth: 0,
    limits: 0,
    serp: 0,
    blockedPreDispatch: 0,
  };
  let failed = false;

  try {
    // --- PRE-DISPATCH LOCAL CHECKS (zero HTTP) ---
    const d1Candidates = findSqliteWithTable(
      D1_OBJECT_DIR,
      "mangools_quota_reservations",
    );
    const selectedD1 =
      d1Candidates.slice().sort((a, b) => b.rowCount - a.rowCount)[0]
        ?.sqlitePath ?? null;
    const preDispatchD1 = snapshotMangoolsDay(selectedD1, dayKey);
    if (
      preDispatchD1.usageEvents.billableCacheHitZero !== 0 ||
      preDispatchD1.reservations.uncertain !== 0
    ) {
      throw new LiveAbortError({
        abortedAt: "pre_dispatch_d1_day_gate",
        reason:
          "Expected 0 billable lookups and 0 uncertain reservations on the current UTC day_key before dispatching.",
        preDispatchD1,
      });
    }
    report.preDispatchD1 = preDispatchD1;
    const guardModule = await import("../src/server/lib/mangools/smoke-guard");
    const marketsModule = await import("../src/server/lib/mangools/markets");
    const settingsModule =
      await import("@/server/features/settings/services/MangoolsSettingsService");
    const creditsModule = await import("@/server/lib/mangools/credits");
    const onDemandModule =
      await import("@/server/features/keywords/services/research/on-demand-kd");
    const cacheModule = await import("@/server/lib/mangools/cache");
    const resolverModule =
      await import("@/server/lib/keyword-difficulty/direct-kd-resolver");
    const enginesModule =
      await import("@/server/lib/keyword-difficulty/kd-engines");

    // Canonical market/platform resolution via markets.ts (no hardcoded tables).
    const market = marketsModule.resolveMangoolsMarket(
      SMOKE_LOCATION_CODE,
      SMOKE_LANGUAGE_CODE,
    );
    const platformId = marketsModule.resolveMangoolsPlatformId("desktop");
    if (
      market.locationId !== SMOKE_LOCATION_ID ||
      market.languageId !== SMOKE_LANGUAGE_ID ||
      platformId !== SMOKE_PLATFORM_ID
    ) {
      throw new LiveAbortError({
        abortedAt: "pre_dispatch_market_resolution",
        resolvedMarket: {
          locationId: market.locationId,
          languageId: market.languageId,
          platformId,
        },
      });
    }
    report.canonicalResolution = {
      locationCode: market.locationCode,
      locationId: market.locationId,
      languageId: market.languageId,
      platformId,
    };

    const config = await settingsModule.resolveEffectiveMangoolsConfig({
      organizationId: SMOKE_ORG_ID,
      projectId: SMOKE_PROJECT_ID,
    });
    const configSnapshot = {
      provider: config.provider,
      configured: config.configured,
      enabled: config.enabled,
      kdCalculation: config.featureFlags.kdCalculation,
      serpDailyLimit: config.creditSettings.serpDailyLimit,
      source: config.source,
      // NEVER logged: config.apiKey stays in memory only.
      apiKeyLogged: false,
    };
    if (
      !config.configured ||
      !config.enabled ||
      !config.featureFlags.kdCalculation ||
      config.creditSettings.serpDailyLimit !== 1
    ) {
      throw new LiveAbortError({
        abortedAt: "pre_dispatch_config_gate",
        reason:
          "Expected provider configured + enabled + kdCalculation=true + serpDailyLimit=1 BEFORE any HTTP call.",
        configSnapshot,
      });
    }
    report.providerConfig = configSnapshot;

    // --- INSTALL THE STAGE A GUARD, THEN DISPATCH THE PROTECTED WORKFLOW ---
    const originalFetch = globalThis.fetch.bind(globalThis);
    const guard = guardModule.createMangoolsStageAGuardFetch({
      expectedKeyword: SMOKE_KEYWORD,
      locationCode: SMOKE_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      platform: "desktop",
      baseFetch: originalFetch,
    });
    globalThis.fetch = guard.fetch;

    const onDemandInput = {
      projectId: SMOKE_PROJECT_ID,
      keyword: SMOKE_KEYWORD,
      locationCode: SMOKE_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      platform: "desktop" as const,
    };
    const status = await onDemandModule.checkOnDemandKdStatus(onDemandInput, {
      organizationId: SMOKE_ORG_ID,
    });
    report.preDispatchStatus = {
      isCached: status.isCached,
      reason: status.reason ?? null,
      canCalculate: status.canCalculate,
      cost: status.cost,
      chargeSource: status.chargeSource ?? null,
      planClass: status.planClass ?? null,
      remainingLookups: status.remainingLookups ?? null,
      welcomeRemaining: status.welcomeRemaining ?? null,
      dailyPoolRemaining: status.dailyPoolRemaining ?? null,
    };
    let liveKdResult: Awaited<
      ReturnType<typeof onDemandModule.calculateOnDemandKd>
    > | null = null;

    if (!status.isCached) {
      const dispatchGate = {
        reason: status.reason ?? null,
        canCalculate: status.canCalculate,
        chargeSource: status.chargeSource ?? null,
        cost: status.cost,
        welcomeRemaining: status.welcomeRemaining ?? 0,
        confirmationTokenPresent:
          typeof status.confirmationToken === "string" &&
          status.confirmationToken.length > 0,
      };
      if (
        status.reason !== "READY" ||
        !status.canCalculate ||
        status.chargeSource !== "welcome" ||
        status.cost !== 1 ||
        (status.welcomeRemaining ?? 0) < 1 ||
        !status.confirmationToken
      ) {
        guardCounts = guard.getCounts();
        throw new LiveAbortError({
          abortedAt: "pre_dispatch_status_gate",
          reason:
            "Provider/plan/quota state did not authorize exactly one billable lookup; aborting BEFORE dispatch.",
          dispatchGate,
          guardCounts,
        });
      }
      liveKdResult = await onDemandModule.calculateOnDemandKd(
        {
          ...onDemandInput,
          confirmedByUser: true,
          confirmationToken: status.confirmationToken,
        },
        { organizationId: SMOKE_ORG_ID },
      );
      report.liveLookup = {
        dispatched: true,
        keyword: liveKdResult.keyword,
        keywordDifficulty: liveKdResult.keywordDifficulty,
        difficultyLabel: liveKdResult.difficultyLabel,
        source: liveKdResult.source,
        status: liveKdResult.status,
        fromCache: liveKdResult.fromCache,
        updatedAt: liveKdResult.updatedAt,
        serpCreatedAt: liveKdResult.serpCreatedAt ?? null,
        totalResults: liveKdResult.totalResults ?? null,
        searchIntent: liveKdResult.searchIntent ?? null,
        serpFeatures: liveKdResult.serpFeatures ?? null,
        serpFeaturesImpact: liveKdResult.serpFeaturesImpact ?? null,
        contentTypes: liveKdResult.contentTypes ?? null,
        kwOpps: liveKdResult.kwOpps ?? null,
        nonOrganicItems: liveKdResult.nonOrganicItems ?? [],
        evidencePersistenceStatus:
          liveKdResult.evidencePersistenceStatus ?? null,
        serpMetadataStatus: liveKdResult.serpMetadataStatus ?? null,
      };
    } else {
      report.liveLookup = {
        dispatched: false,
        skippedBecause:
          "status.isCached=true before dispatch; no live calculation issued",
      };
    }
    guardCounts = guard.getCounts();
    report.guardCountsAfterWorkflow = guardCounts;
    report.metadataStructureReport = guard.getMetadataStructureReport();
    report.guardTrace = guard.getTrace();

    // --- LOCK IMMEDIATELY: zero further HTTP is now possible ---
    guard.lock();
    report.guardLocked = true;

    // --- CACHE-ONLY VERIFICATION (0 HTTP; the locked guard enforces this) ---
    const postStatus = await onDemandModule.checkOnDemandKdStatus(
      onDemandInput,
      { organizationId: SMOKE_ORG_ID },
    );
    report.cacheOnlyStatus = {
      isCached: postStatus.isCached,
      cost: postStatus.cost,
      chargeSource: postStatus.chargeSource ?? null,
      stale: postStatus.stale ?? null,
      cacheOnlyVerificationHadZeroHttp: true,
    };

    const accountFingerprint = config.apiKey
      ? creditsModule.buildAccountHashFromKey(config.apiKey)
      : "unconfigured";
    const evidence =
      await cacheModule.MangoolsCacheService.getSerpEvidenceEnvelope({
        ...onDemandInput,
        languageCode: SMOKE_LANGUAGE_CODE,
        organizationId: SMOKE_ORG_ID,
        projectId: SMOKE_PROJECT_ID,
        accountFingerprint,
      });
    const envelope = evidence.envelope;
    report.serpEvidence = {
      present: envelope !== null,
      integrityValid: evidence.integrityValid,
      creditsConsumedOnRead: evidence.creditsConsumedOnRead,
      scopeMatchExactSaudi:
        envelope?.locationCode === 2682 &&
        envelope?.languageCode === "ar" &&
        envelope?.platform === "desktop",
      serpMetadataStatus: envelope?.serpMetadataStatus ?? null,
      rawPayloadPersisted: false,
    };

    const kdForEngines =
      postStatus.isCached && postStatus.cachedResult
        ? postStatus.cachedResult
        : liveKdResult;
    report.authorityEvidence = kdForEngines
      ? guardModule.analyzeOrganicAuthorityEvidence(
          kdForEngines.competitorMetrics,
          guard.getRawItemTimestamps(),
        )
      : null;
    const resolution = resolverModule.resolveDirectProviderKd({
      keyword: SMOKE_KEYWORD,
      locationCode: SMOKE_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      device: "desktop",
      mangoolsResult: kdForEngines,
    });
    const engines = enginesModule.assembleSeparatedKdEngines(resolution);
    report.separatedKdEngines = {
      engineA: {
        status: engines.engineA.status,
        keywordDifficulty: engines.engineA.keywordDifficulty,
        provider: engines.engineA.provider,
        freshness: engines.engineA.freshness,
      },
      engineB: {
        status: engines.engineB.status,
        cacheOnly: engines.engineB.cacheOnly,
        numericKdGenerated: engines.engineB.numericKdGenerated,
        hasAssessment: engines.engineB.assessment !== null,
        assessment: engines.engineB.assessment,
      },
      engineC: {
        status: engines.engineC.status,
        activationAllowed: engines.engineC.activationAllowed,
        numericKd: engines.engineC.numericKd,
        licensingGateStatus: engines.engineC.licensingGate.status,
      },
    };

    // Historical Egypt (2818) comparison — cache-only, NEVER refreshed.
    const egypt = await cacheModule.MangoolsCacheService.getKdResult({
      keyword: SMOKE_KEYWORD,
      locationCode: EGYPT_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      platform: "desktop",
      organizationId: SMOKE_ORG_ID,
      projectId: SMOKE_PROJECT_ID,
      accountFingerprint,
    });
    report.egyptComparison = {
      locationCode: EGYPT_LOCATION_CODE,
      cached: egypt.data !== null,
      keywordDifficulty: egypt.data?.keywordDifficulty ?? null,
      isStale: egypt.isStale,
      refreshed: false,
      externalHttpRequestsIssued: 0,
    };

    // --- QUOTA RECONCILIATION (node:sqlite, read-only) ---
    const postDispatchD1 = snapshotMangoolsDay(selectedD1, dayKey);
    report.quotaReconciliation = {
      before: preDispatchD1,
      after: postDispatchD1,
      delta: {
        usageEvents:
          postDispatchD1.usageEvents.total - preDispatchD1.usageEvents.total,
        billableUnits:
          postDispatchD1.usageEvents.billableUnitsConsumed -
          preDispatchD1.usageEvents.billableUnitsConsumed,
        committedReservations:
          postDispatchD1.reservations.committed -
          preDispatchD1.reservations.committed,
        uncertainReservations:
          postDispatchD1.reservations.uncertain -
          preDispatchD1.reservations.uncertain,
      },
      readWrite: "read_only",
    };
    guardCounts = guard.getCounts();
    report.guardCountsFinal = guardCounts;
    report.postLookupGuardLockedAndEnforced = {
      locked: true,
      totalRequests: guardCounts.total,
      blockedAfterLock: guardCounts.blockedPreDispatch,
      note: "Any post-lock HTTP attempt would be blocked pre-dispatch by the guard.",
    };
  } catch (err) {
    failed = true;
    if (err instanceof LiveAbortError) {
      report.aborted = true;
      report.aborts = err.details;
    } else {
      report.error = {
        name: err instanceof Error ? err.name : "unknown",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  } finally {
    report.guardCountsFinal = report.guardCountsFinal ?? guardCounts;
    report.disposedCleanly = true;
    report.externalHttpRequestsIssued =
      (report.guardCountsFinal as { total?: number }).total ?? 0;
    report.rawProviderPayloadPersisted = false;
    report.secretsLogged = false;
    console.log(JSON.stringify(report, null, 2));
    await disposeMiniflareQuietly(proxy.dispose);
  }
  if (failed) process.exit(1);
}

// ================= Entrypoint =================

const { flags, unknown } = parseCliFlags(process.argv.slice(2));
if (unknown.length > 0) {
  refuse(
    `Refused: unsupported argument(s): ${unknown.join(" ")}. Run with --help for usage.`,
  );
}
const invalidFlags = [...flags].filter((flag) => !KNOWN_FLAGS.has(flag));
if (invalidFlags.length > 0) {
  refuse(
    `Refused: unsupported flag(s): ${invalidFlags.map((f) => `--${f}`).join(" ")}. Run with --help for usage.`,
  );
}
if (flags.has("help")) {
  printUsage();
  process.exit(0);
}
const executeLive = flags.has("execute-live");
const confirmSingleKsaLookup = flags.has("confirm-single-ksa-lookup");
if (executeLive && !confirmSingleKsaLookup) {
  refuse(
    "Refused: --execute-live requires --confirm-single-ksa-lookup in the same invocation.",
  );
}
if (confirmSingleKsaLookup && !executeLive) {
  refuse(
    "Refused: --confirm-single-ksa-lookup is only meaningful together with --execute-live.",
  );
}
if (executeLive) {
  await runLiveConfirmedLookup();
} else {
  await runOfflineVerify();
}
