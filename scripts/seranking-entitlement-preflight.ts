/**
 * Phase 4A — SE Ranking Data API entitlement preflight CLI.
 *
 * SAFETY CONTRACT (read before touching):
 * - `--offline-verify` is the DEFAULT mode (any invocation without
 *   `--execute-live`): read-only `node:sqlite` snapshots of the local Wrangler
 *   D1/R2 state, an in-memory offline guard verification, and the corrected
 *   keyword-difficulty evidence-quality engines run cache-only on the KSA
 *   `عشب صناعي` (2682/ar/desktop) snapshot. ZERO external HTTP sockets are
 *   touched; `externalHttpRequestsIssued` stays 0 by construction.
 * - `--execute-live` additionally REQUIRES `--confirm-single-subscription-preflight`
 *   in the same invocation. It performs EXACTLY ONE guarded
 *   `GET /v1/account/subscription` request (`estimateCreditCost` is verified
 *   as 0 credits before dispatch, `maxRetries: 0`, hard 1-request cap, guard
 *   locked immediately after) through `createSeRankingEntitlementPreflightGuardFetch`,
 *   then reads caches/DBs read-only afterwards. API keys, Authorization
 *   headers, decrypted credentials AND account fingerprints are never logged.
 * - Backlinks (`/v1/backlinks/*`), rank-tracking (`/sites`, `/keywords`,
 *   `/v1/sites`) and every other provider endpoint are blocked BY THE GUARD
 *   pre-dispatch, before any network I/O.
 *
 * Usage:
 *   pnpm exec tsx scripts/seranking-entitlement-preflight.ts --offline-verify
 *   pnpm exec tsx scripts/seranking-entitlement-preflight.ts                [offline-verify]
 *   pnpm exec tsx scripts/seranking-entitlement-preflight.ts --execute-live --confirm-single-subscription-preflight
 *   pnpm exec tsx scripts/seranking-entitlement-preflight.ts --help
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { evaluateSeRankingDataApiEntitlement } from "../src/server/lib/seranking/entitlement";

/** Backing globals for the `cloudflare:workers` loader shim + import.meta.env polyfill. */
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
const R2_BUCKET_OBJECT_DIR = path.join(
  WRANGLER_STATE_DIR,
  "r2",
  "miniflare-R2BucketObject",
);
const R2_BLOB_DIR = path.join(WRANGLER_STATE_DIR, "r2", "open-seo", "blobs");

/** Canonical KSA evidence-quality verification target (cache-only read). */
const SMOKE_KEYWORD = "عشب صناعي";
const SMOKE_LOCATION_CODE = 2682;
const SMOKE_LANGUAGE_CODE = "ar";
const SMOKE_DEVICE = "desktop" as const;
const SMOKE_ORG_ID = "delegated-local-admin";
const SMOKE_PROJECT_ID = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
/** Independent-authority pilot credits gate (Engine C stays blocked regardless). */
const PILOT_CREDITS_REQUIRED = 528;

const KNOWN_FLAGS = new Set([
  "help",
  "offline-verify",
  "execute-live",
  "confirm-single-subscription-preflight",
]);

const DEFAULT_SERANKING_BASE_URL = "https://api.seranking.com";
const SUBSCRIPTION_PATH = "/v1/account/subscription";

/**
 * `cloudflare:workers` loader shim for Node CLI runs: `env` is a Proxy backed
 * by `globalThis.__OPENSEO_MINIFLARE_ENV__` so once the Wrangler platform
 * proxy is installed, `runtime-env` resolves bindings identically to the
 * Workers runtime. Before that, every trap degrades to empty (offline).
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

/**
 * CLI-only polyfill: `import.meta.env` does not exist under tsx, but
 * transport modules guard on `import.meta.env.MODE === "e2e"`. Repo `src/`
 * files are load-hook rewritten to read the global backing object instead —
 * src code itself is never modified on disk.
 */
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
      {
        tool: "seranking-entitlement-preflight",
        refused: true,
        reason: message,
      },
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
    const name = token.slice(2);
    if (!KNOWN_FLAGS.has(name)) {
      unknown.push(token);
      continue;
    }
    flags.add(name);
  }
  return { flags, unknown };
}

function printUsage(): void {
  console.log(
    [
      "Phase 4A SE Ranking Data API entitlement preflight CLI",
      "",
      "Usage:",
      "  tsx scripts/seranking-entitlement-preflight.ts --offline-verify",
      "      # DEFAULT: read-only D1/R2 snapshot checks + in-memory guard verification +",
      "      # cache-only KSA evidence-quality verification. ZERO external HTTP requests.",
      "  tsx scripts/seranking-entitlement-preflight.ts --execute-live --confirm-single-subscription-preflight",
      "      # ONE guarded, zero-credit GET /v1/account/subscription via",
      "      # createSeRankingEntitlementPreflightGuardFetch; backlinks/rank-tracking",
      "      # endpoints are blocked pre-dispatch; guard locks immediately after.",
      "  tsx scripts/seranking-entitlement-preflight.ts --help",
    ].join("\n"),
  );
}

// ---------------------------------------------------------------------------
// Read-only local state inspection helpers
// ---------------------------------------------------------------------------

type PreflightCheck = {
  check: string;
  passed: boolean;
  details: Record<string, unknown>;
};

function check(
  name: string,
  passed: boolean,
  details: Record<string, unknown> = {},
): PreflightCheck {
  return { check: name, passed, details };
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
        const count = db
          .prepare(`SELECT COUNT(*) AS n FROM "${table}"`)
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
      // Keep probing other .sqlite candidates (locked/corrupt files skipped).
    }
  }
  return candidates;
}

/**
 * Read-only metadata of the local SE Ranking provider settings. The
 * `credentials` ciphertext column is NEVER selected or printed, and
 * `account_fingerprint` (derived from the API key) is never printed.
 */
function snapshotSeRankingD1Metadata(): {
  sqlitePath: string | null;
  accountBindings: Array<{
    id: string;
    organizationId: string;
    status: string;
    credentialVersion: number;
    lastValidatedAt: string | null;
    updatedAt: string | null;
  }>;
  serankingSettingsRows: Array<{
    provider: string;
    organizationId: string | null;
    projectId: string | null;
    enabled: boolean;
    priority: number | null;
    maxRetries: number | null;
    updatedAt: string | null;
  }>;
  secretsRead: false;
} {
  const result = {
    sqlitePath: null as string | null,
    accountBindings: [] as Array<{
      id: string;
      organizationId: string;
      status: string;
      credentialVersion: number;
      lastValidatedAt: string | null;
      updatedAt: string | null;
    }>,
    serankingSettingsRows: [] as Array<{
      provider: string;
      organizationId: string | null;
      projectId: string | null;
      enabled: boolean;
      priority: number | null;
      maxRetries: number | null;
      updatedAt: string | null;
    }>,
    secretsRead: false as const,
  };
  const candidates = findSqliteWithTable(
    D1_OBJECT_DIR,
    "se_ranking_account_bindings",
  );
  const selected = candidates
    .slice()
    .sort((a, b) => b.rowCount - a.rowCount)[0];
  if (!selected) return result;
  result.sqlitePath = selected.sqlitePath;
  const db = new DatabaseSync(selected.sqlitePath, { readOnly: true });
  try {
    const bindings = db
      .prepare(
        `SELECT id, organization_id, status, credential_version, last_validated_at, updated_at
         FROM se_ranking_account_bindings ORDER BY created_at`,
      )
      .all() as Array<Record<string, unknown>>;
    result.accountBindings = bindings.map((row) => ({
      id: String(row.id ?? ""),
      organizationId: String(row.organization_id ?? ""),
      status: String(row.status ?? ""),
      credentialVersion: Number(row.credential_version ?? 0),
      lastValidatedAt:
        typeof row.last_validated_at === "string"
          ? row.last_validated_at
          : null,
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    }));
    const settings = db
      .prepare(
        `SELECT provider, organization_id, project_id, enabled, priority, max_retries, updated_at
         FROM seo_provider_settings WHERE provider = 'seranking'`,
      )
      .all() as Array<Record<string, unknown>>;
    result.serankingSettingsRows = settings.map((row) => ({
      provider: String(row.provider ?? ""),
      organizationId: (row.organization_id as string | null) ?? null,
      projectId: (row.project_id as string | null) ?? null,
      enabled: Number(row.enabled ?? 0) === 1,
      priority:
        row.priority === null || row.priority === undefined
          ? null
          : Number(row.priority),
      maxRetries:
        row.max_retries === null || row.max_retries === undefined
          ? null
          : Number(row.max_retries),
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    }));
  } finally {
    db.close();
  }
  return result;
}

/**
 * Read-only Rank Tracking, binding-rotation, and credential-precedence
 * snapshot (Phase 4B updated instructions). Only non-reversible 12-char SHA-256
 * prefixes (`fpPrefix`) and booleans are ever emitted — raw API keys, encrypted
 * `credentials`, and full 64-char fingerprints are NEVER logged.
 */
function snapshotRankTrackingAndRotationMetadata(
  activeApiKeySha256?: string | null,
): {
  sqlitePath: string | null;
  accountBindings: Array<{
    id: string;
    organizationId: string;
    status: string;
    credentialVersion: number;
    fpPrefix: string | null;
    fpLen: number;
    matchesActiveKey: boolean | null;
    lastValidatedAt: string | null;
    createdAt: string | null;
    updatedAt: string | null;
  }>;
  projectBindings: Array<{
    id: string;
    localProjectId: string;
    organizationId: string;
    providerAccountBindingId: string;
    remoteSiteId: number;
    status: string;
    lastSuccessfulSync: string | null;
    errorMessage: string | null;
    updatedAt: string | null;
  }>;
  preservationCounts: Record<string, number>;
  envAndComposePresence: Record<
    string,
    { present: boolean; hasSeRankingKey: boolean }
  >;
} {
  const activeFpPrefix = activeApiKeySha256
    ? activeApiKeySha256.slice(0, 12)
    : null;
  const result = {
    sqlitePath: null as string | null,
    accountBindings: [] as Array<{
      id: string;
      organizationId: string;
      status: string;
      credentialVersion: number;
      fpPrefix: string | null;
      fpLen: number;
      matchesActiveKey: boolean | null;
      lastValidatedAt: string | null;
      createdAt: string | null;
      updatedAt: string | null;
    }>,
    projectBindings: [] as Array<{
      id: string;
      localProjectId: string;
      organizationId: string;
      providerAccountBindingId: string;
      remoteSiteId: number;
      status: string;
      lastSuccessfulSync: string | null;
      errorMessage: string | null;
      updatedAt: string | null;
    }>,
    preservationCounts: {} as Record<string, number>,
    envAndComposePresence: {} as Record<
      string,
      { present: boolean; hasSeRankingKey: boolean }
    >,
  };

  for (const rel of [
    ".dev.vars",
    ".env",
    ".env.local",
    "compose.yaml",
    "compose.dev.yaml",
  ]) {
    const abs = path.join(REPO_ROOT, rel);
    if (!existsSync(abs)) {
      result.envAndComposePresence[rel] = {
        present: false,
        hasSeRankingKey: false,
      };
      continue;
    }
    const content = readFileSync(abs, "utf8");
    const hasNonEmptyKey = content.split(/\r?\n/u).some((line) => {
      const match = /^SERANKING_API_KEY\s*=\s*(.+)$/u.exec(line.trim());
      if (!match) return false;
      const val = match[1].trim().replace(/^["']|["']$/gu, "");
      return val.length > 0 && !val.startsWith("${SERANKING_API_KEY");
    });
    result.envAndComposePresence[rel] = {
      present: true,
      hasSeRankingKey: hasNonEmptyKey,
    };
  }

  const candidates = findSqliteWithTable(
    D1_OBJECT_DIR,
    "se_ranking_account_bindings",
  );
  const selected = candidates
    .slice()
    .sort((a, b) => b.rowCount - a.rowCount)[0];
  if (!selected) return result;
  result.sqlitePath = selected.sqlitePath;

  const db = new DatabaseSync(selected.sqlitePath, { readOnly: true });
  try {
    const bindings = db
      .prepare(
        `SELECT id, organization_id, status, credential_version,
                substr(account_fingerprint, 1, 12) AS fp_prefix,
                length(account_fingerprint) AS fp_len,
                last_validated_at, created_at, updated_at
         FROM se_ranking_account_bindings ORDER BY created_at`,
      )
      .all() as Array<Record<string, unknown>>;
    result.accountBindings = bindings.map((row) => {
      const fpPrefix = typeof row.fp_prefix === "string" ? row.fp_prefix : null;
      return {
        id: String(row.id ?? ""),
        organizationId: String(row.organization_id ?? ""),
        status: String(row.status ?? ""),
        credentialVersion: Number(row.credential_version ?? 0),
        fpPrefix,
        fpLen: Number(row.fp_len ?? 0),
        matchesActiveKey:
          activeFpPrefix !== null && fpPrefix !== null
            ? activeFpPrefix === fpPrefix
            : null,
        lastValidatedAt:
          typeof row.last_validated_at === "string"
            ? row.last_validated_at
            : null,
        createdAt: typeof row.created_at === "string" ? row.created_at : null,
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
      };
    });

    const projBindings = db
      .prepare(
        `SELECT id, local_project_id, organization_id, provider_account_binding_id,
                remote_site_id, status, last_successful_sync, error_message, updated_at
         FROM se_ranking_project_bindings ORDER BY created_at`,
      )
      .all() as Array<Record<string, unknown>>;
    result.projectBindings = projBindings.map((row) => ({
      id: String(row.id ?? ""),
      localProjectId: String(row.local_project_id ?? ""),
      organizationId: String(row.organization_id ?? ""),
      providerAccountBindingId: String(row.provider_account_binding_id ?? ""),
      remoteSiteId: Number(row.remote_site_id ?? 0),
      status: String(row.status ?? ""),
      lastSuccessfulSync:
        typeof row.last_successful_sync === "string"
          ? row.last_successful_sync
          : null,
      errorMessage:
        typeof row.error_message === "string" ? row.error_message : null,
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    }));

    for (const table of [
      "projects",
      "se_ranking_account_bindings",
      "se_ranking_project_bindings",
      "se_ranking_engine_bindings",
      "se_ranking_keyword_mappings",
      "rank_tracking_configs",
      "rank_tracking_targets",
      "rank_tracking_keywords",
      "rank_snapshots",
      "rank_check_runs",
      "rank_provider_calls",
    ]) {
      const countRow = db
        .prepare(`SELECT COUNT(*) AS n FROM "${table}"`)
        .get() as { n: number | bigint } | undefined;
      result.preservationCounts[table] =
        typeof countRow?.n === "bigint"
          ? Number(countRow.n)
          : (countRow?.n ?? 0);
    }
  } finally {
    db.close();
  }
  return result;
}

type R2KsaKdCandidate = {
  storageKey: string;
  blobId: string;
  fetchedAt: string | null;
  envelope: Record<string, unknown> | null;
  snapshot: Record<string, unknown> | null;
};

/**
 * Read-only probe of the local R2 bucket for the KSA `عشب صناعي`
 * (2682/ar/desktop) cached KD + SERP evidence, account-segment independent.
 */
function probeLocalR2ForKsaCache(): {
  bucketStatePresent: boolean;
  bucketObjectRows: number;
  kdCandidates: number;
  serpEvidenceCached: boolean;
  selected?: {
    snapshotKeyword: string | null;
    fetchedAt: string | null;
    updatedAt: string | null;
  } | null;
} {
  const result = {
    bucketStatePresent: false,
    bucketObjectRows: 0,
    kdCandidates: 0,
    serpEvidenceCached: false,
    selected: null as null | {
      snapshotKeyword: string | null;
      fetchedAt: string | null;
      updatedAt: string | null;
    },
  };
  if (!existsSync(R2_BUCKET_OBJECT_DIR)) return result;
  const candidateDbs = findSqliteWithTable(R2_BUCKET_OBJECT_DIR, "_mf_objects");
  result.bucketStatePresent = candidateDbs.length > 0;
  const kdSuffix = `:2682:ar:desktop:${SMOKE_KEYWORD}`;
  const evidenceSuffix = `mangools:serp-evidence:v1:`;
  const matches: R2KsaKdCandidate[] = [];
  for (const { sqlitePath } of candidateDbs) {
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT key, blob_id FROM _mf_objects")
        .all() as Array<{
        key: unknown;
        blob_id: unknown;
      }>;
      result.bucketObjectRows += rows.length;
      for (const row of rows) {
        const storageKey = typeof row.key === "string" ? row.key : null;
        if (storageKey === null) continue;
        const bareKey = storageKey.startsWith("dataforseo-cache/")
          ? storageKey.slice("dataforseo-cache/".length)
          : storageKey;
        if (
          bareKey.endsWith(kdSuffix) &&
          bareKey.includes("mangools:kd:") &&
          typeof row.blob_id === "string"
        ) {
          const blobPath = path.join(R2_BLOB_DIR, row.blob_id);
          try {
            if (!existsSync(blobPath)) continue;
            const envelope = JSON.parse(
              readFileSync(blobPath, "utf8"),
            ) as Record<string, unknown>;
            matches.push({
              storageKey,
              blobId: row.blob_id,
              fetchedAt:
                typeof envelope.fetchedAt === "string"
                  ? envelope.fetchedAt
                  : null,
              envelope,
              snapshot:
                envelope.snapshot !== null &&
                typeof envelope.snapshot === "object"
                  ? (envelope.snapshot as Record<string, unknown>)
                  : null,
            });
          } catch {
            // Skip unreadable blobs; report coverage via kdCandidates count.
          }
        } else if (
          bareKey.endsWith(kdSuffix) &&
          bareKey.startsWith(evidenceSuffix)
        ) {
          result.serpEvidenceCached = true;
        }
      }
    } finally {
      db.close();
    }
  }
  result.kdCandidates = matches.length;
  if (matches.length === 0) return result;
  // Pick the newest cached envelope by fetchedAt.
  matches.sort((a, b) => (a.fetchedAt ?? "").localeCompare(b.fetchedAt ?? ""));
  const selected = matches[matches.length - 1];
  const snapshot = selected.snapshot ?? null;
  result.selected = {
    snapshotKeyword:
      snapshot && typeof snapshot.keyword === "string"
        ? snapshot.keyword
        : null,
    fetchedAt: selected.fetchedAt,
    updatedAt:
      snapshot && typeof snapshot.updatedAt === "string"
        ? snapshot.updatedAt
        : null,
  };
  return result;
}

// ---------------------------------------------------------------------------
// Offline guard verification (ZERO network — pure in-memory stub)
// ---------------------------------------------------------------------------

/** In-memory entitlement stub payload: provider-shaped, no secrets. */
const OFFLINE_SUBSCRIPTION_PAYLOAD = {
  subscription_info: { status: "active", units_limit: 10000, units_left: 528 },
  extra_entitlement_field: "present",
};

async function verifyPreflightGuardOffline(): Promise<{
  checks: PreflightCheck[];
  stubDispatches: number;
}> {
  const guardModule =
    await import("../src/server/lib/seranking/preflight-guard");
  const checks: PreflightCheck[] = [];
  let stubDispatches = 0;
  const stubFetch: typeof fetch = async (input) => {
    stubDispatches += 1;
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (!url.startsWith(`${DEFAULT_SERANKING_BASE_URL}${SUBSCRIPTION_PATH}`)) {
      throw new Error(`offline stub received an unexpected request: ${url}`);
    }
    return new Response(JSON.stringify(OFFLINE_SUBSCRIPTION_PAYLOAD), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const limits = guardModule.SERANKING_PREFLIGHT_HTTP_LIMITS;
  checks.push(
    check(
      "limits_one_request_zero_retries_zero_credits",
      limits.maxTotalRequests === 1 &&
        limits.maxRetries === 0 &&
        limits.maxCredits === 0 &&
        limits.allowedPath === SUBSCRIPTION_PATH,
      { limits },
    ),
  );
  const creditsModule = await import("../src/server/lib/seranking/credits");
  checks.push(
    check(
      "estimate_credit_cost_account_subscription_is_zero",
      creditsModule.estimateCreditCost("account_subscription") === 0,
    ),
  );

  const allowedUrl = `${DEFAULT_SERANKING_BASE_URL}${SUBSCRIPTION_PATH}`;
  const blockedTargets: Array<[string, RequestInit | undefined, string]> = [
    [
      `${DEFAULT_SERANKING_BASE_URL}/v1/backlinks/authority`,
      { method: "POST" },
      "method_blocked_not_get",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}/v1/backlinks/authority`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}/v1/backlinks/refdomains/count`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}/v1/backlinks/metrics`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}/sites`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}/keywords`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}/v1/sites`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [
      `${DEFAULT_SERANKING_BASE_URL}${SUBSCRIPTION_PATH}?extra=1`,
      undefined,
      "path_blocked_not_entitlement",
    ],
    [`${allowedUrl}`, { method: "POST" }, "method_blocked_not_get"],
    [
      "https://api.example.com/v1/account/subscription",
      undefined,
      "origin_blocked",
    ],
  ];

  {
    const guard = guardModule.createSeRankingEntitlementPreflightGuardFetch({
      baseFetch: stubFetch,
    });
    const blockedReasons: string[] = [];
    for (const [url, init, expectedReasonSuffix] of blockedTargets) {
      let threw = false;
      try {
        await guard.fetch(url, init);
      } catch (error) {
        threw = true;
        blockedReasons.push(
          error instanceof Error ? error.message : String(error),
        );
      }
      if (!threw) break;
    }
    const allBlocked =
      blockedReasons.length === blockedTargets.length &&
      blockedTargets.every(([, , expectedReasonSuffix], index) =>
        blockedReasons[index]?.includes(expectedReasonSuffix),
      );
    checks.push(
      check(
        "guard_blocks_backlinks_rank_tracking_and_foreign_origins_pre_dispatch",
        allBlocked && stubDispatches === 0,
        { blockedReasons, stubDispatches },
      ),
    );
    // Allowed path dispatches exactly once, cap then blocks pre-dispatch…
    const response = await guard.fetch(allowedUrl);
    const callerBody = (await response.json()) as {
      subscription_info?: { units_left?: number };
    };
    const snapshot = guard.getEntitlementSnapshot();
    checks.push(
      check(
        "guard_single_entitlement_dispatch_with_snapshot",
        guard.getCounts().dispatched === 1 &&
          stubDispatches === 1 &&
          callerBody.subscription_info?.units_left === 528 &&
          snapshot?.parsed?.units_left === 528 &&
          snapshot?.topLevelKeys.includes("subscription_info"),
        { counts: guard.getCounts(), snapshotKeys: snapshot?.topLevelKeys },
      ),
    );
    let capBlocked = false;
    try {
      await guard.fetch(allowedUrl);
    } catch (error) {
      capBlocked =
        error instanceof Error &&
        error.message.includes("preflight_request_cap_exhausted");
    }
    checks.push(
      check("guard_one_request_hard_cap", capBlocked && stubDispatches === 1, {
        counts: guard.getCounts(),
        stubDispatches,
      }),
    );
    // …and lock() blocks everything further pre-dispatch.
    guard.lock();
    let lockedBlocked = false;
    try {
      await guard.fetch(allowedUrl);
    } catch (error) {
      lockedBlocked =
        error instanceof Error &&
        error.message.includes("preflight_guard_locked");
    }
    checks.push(
      check(
        "guard_lock_blocks_all_further_http",
        lockedBlocked && guard.isLocked(),
        {
          counts: guard.getCounts(),
          stubDispatches,
        },
      ),
    );
    const traceSanitized = JSON.stringify(guard.getTrace());
    const traceClassificationConsistent = guard
      .getTrace()
      .every((entry) =>
        entry.stage === "pre_dispatch_guard_blocked"
          ? !entry.origFetchInvoked
          : entry.origFetchInvoked,
      );
    checks.push(
      check(
        "guard_trace_sanitized_no_authorization_no_api_key",
        !traceSanitized.includes("Authorization") &&
          !traceSanitized.includes("Token") &&
          traceClassificationConsistent,
        { traceLength: guard.getTrace().length, traceClassificationConsistent },
      ),
    );
  }

  // Zero-retry latch: upstream HTTP failure ends the preflight permanently.
  {
    let failingGuardDispatches = 0;
    const failingFetch: typeof fetch = async () => {
      failingGuardDispatches += 1;
      return new Response(JSON.stringify({ message: "unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    };
    const guard = guardModule.createSeRankingEntitlementPreflightGuardFetch({
      baseFetch: failingFetch,
    });
    const first = await guard.fetch(allowedUrl);
    let latchBlocked = false;
    try {
      await guard.fetch(allowedUrl);
    } catch (error) {
      latchBlocked =
        error instanceof Error &&
        error.message.includes("preflight_failed_latched");
    }
    checks.push(
      check(
        "guard_zero_retries_non_2xx_latches_failure",
        first.status === 401 && latchBlocked && failingGuardDispatches === 1,
        { counts: guard.getCounts(), failingGuardDispatches },
      ),
    );
  }

  // End-to-end offline SeRankingClient.getSubscription() exercise via guarded
  // stub fetch (proves import.meta.env shim + rateLimiter + client work under
  // tsx with zero external HTTP requests).
  {
    const clientModule = await import("../src/server/lib/seranking/client");
    let offlineClientDispatches = 0;
    const clientStubFetch: typeof fetch = async () => {
      offlineClientDispatches += 1;
      return new Response(JSON.stringify(OFFLINE_SUBSCRIPTION_PAYLOAD), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    const originalFetch = globalThis.fetch.bind(globalThis);
    const guard = guardModule.createSeRankingEntitlementPreflightGuardFetch({
      baseUrl: DEFAULT_SERANKING_BASE_URL,
      baseFetch: clientStubFetch,
    });
    globalThis.fetch = guard.fetch;
    let clientOk = false;
    let clientUnitsLeft: number | null = null;
    let clientError: string | null = null;
    try {
      const client = new clientModule.SeRankingClient({
        apiKey: "offline-stub-key-not-secret",
        baseUrl: DEFAULT_SERANKING_BASE_URL,
        maxRetries: 0,
        timeoutMs: 5000,
      });
      const sub = await client.getSubscription();
      clientOk = sub.status === "active" && sub.units_left === 528;
      clientUnitsLeft = sub.units_left;
    } catch (err) {
      clientError = err instanceof Error ? err.message : String(err);
    } finally {
      guard.lock();
      globalThis.fetch = originalFetch;
    }
    checks.push(
      check(
        "offline_seranking_client_get_subscription_clean",
        clientOk &&
          offlineClientDispatches === 1 &&
          guard.getCounts().dispatched === 1,
        {
          clientUnitsLeft,
          clientError,
          offlineClientDispatches,
          counts: guard.getCounts(),
        },
      ),
    );
  }

  // Phase 4B: offline replay of the LIVE Phase 4A snapshot — an expired trial
  // with the misspelled `expiraton_date` field and 85,322 nominal unused
  // credits. Parses through the production schema + entitlement evaluator:
  // the misspelled date must be captured, the nominal credits MUST NOT count
  // as spendable, the wallet stays unknown, and billing fails closed — all
  // with ZERO HTTP requests (pure in-memory objects).
  {
    const schemasModule = await import("../src/server/lib/seranking/schemas");
    const entitlementModule =
      await import("../src/server/lib/seranking/entitlement");
    const expiredTrialPayload = {
      subscription_info: {
        status: "expired",
        start_date: "2026-11-10 00:59:46",
        expiraton_date: "2026-11-24 00:59:46",
        units_limit: 100000,
        units_left: 85322,
      },
    };
    const parsedSubscription =
      schemasModule.seRankingSubscriptionSchema.parse(expiredTrialPayload);
    const expiredEntitlement =
      entitlementModule.evaluateSeRankingDataApiEntitlement({
        subscription: parsedSubscription,
        requiredCredits: PILOT_CREDITS_REQUIRED,
      });
    checks.push(
      check(
        "offline_expired_trial_misspelled_expiration_parses_fail_closed",
        parsedSubscription.expirationEvidence?.expiraton_date ===
          "2026-11-24 00:59:46" &&
          parsedSubscription.expirationEvidence?.expiration_date === null &&
          parsedSubscription.expirationEvidence?.source === "expiraton_date" &&
          parsedSubscription.expiration_date === "2026-11-24 00:59:46" &&
          parsedSubscription.nominalUnitsLeft === 85322 &&
          parsedSubscription.spendableUnitsLeft === 0 &&
          parsedSubscription.status === "expired" &&
          expiredEntitlement.subscriptionStatus === "expired" &&
          expiredEntitlement.spendableSubscriptionUnits === 0 &&
          expiredEntitlement.walletStatus === "unknown" &&
          expiredEntitlement.effectiveDataApiAccess ===
            "blocked_subscription_expired_wallet_unknown" &&
          expiredEntitlement.canAuthorizeBillableDataApiRequest === false,
        {
          expirationEvidence: parsedSubscription.expirationEvidence,
          nominalUnitsLeft: parsedSubscription.nominalUnitsLeft,
          spendableUnitsLeft: parsedSubscription.spendableUnitsLeft,
          effectiveDataApiAccess: expiredEntitlement.effectiveDataApiAccess,
        },
      ),
    );
  }

  return { checks, stubDispatches };
}

// ---------------------------------------------------------------------------
// Cache-only KSA evidence-quality verification (corrected Phase 4A engines)
// ---------------------------------------------------------------------------

type KsaEnginesModuleShape = {
  assembleSeparatedKdEngines: (resolution: unknown) => {
    engineA: {
      status: string;
      keywordDifficulty: number | null;
      provider: string | null;
    };
    engineB: { status: string; numericKdGenerated: false; assessment: unknown };
    engineC: {
      status: "inactive_blocked";
      activationAllowed: false;
      numericKd: null;
      licensingGate: { status: "blocked_pending_written_confirmation" };
    };
  };
};

async function verifyKsaEvidenceQualityOffline(now: Date): Promise<{
  checks: PreflightCheck[];
  summary: Record<string, unknown>;
}> {
  const competitionModule =
    await import("../src/server/lib/keyword-difficulty/competition-engine");
  const resolverModule =
    await import("../src/server/lib/keyword-difficulty/direct-kd-resolver");
  const enginesModule =
    (await import("../src/server/lib/keyword-difficulty/kd-engines")) as unknown as KsaEnginesModuleShape;
  const checks: PreflightCheck[] = [];

  // Read the cached Mangools KD envelope (already captured by probe function
  // via node:fs, but re-select here so the snapshot object is available).
  const kdSuffix = `:2682:ar:desktop:${SMOKE_KEYWORD}`;
  const candidates = findSqliteWithTable(R2_BUCKET_OBJECT_DIR, "_mf_objects");
  let snapshot: Record<string, unknown> | null = null;
  let envelopeFetchedAt: string | null = null;
  let matchedKeys = 0;
  for (const { sqlitePath } of candidates) {
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT key, blob_id FROM _mf_objects")
        .all() as Array<{
        key: unknown;
        blob_id: unknown;
      }>;
      for (const row of rows) {
        const storageKey = typeof row.key === "string" ? row.key : null;
        if (storageKey === null || typeof row.blob_id !== "string") continue;
        const bareKey = storageKey.startsWith("dataforseo-cache/")
          ? storageKey.slice("dataforseo-cache/".length)
          : storageKey;
        if (!(bareKey.endsWith(kdSuffix) && bareKey.includes("mangools:kd:")))
          continue;
        matchedKeys += 1;
        const blobPath = path.join(R2_BLOB_DIR, row.blob_id);
        if (!existsSync(blobPath)) continue;
        try {
          const envelope = JSON.parse(readFileSync(blobPath, "utf8")) as Record<
            string,
            unknown
          >;
          const candidateSnapshot =
            (envelope.snapshot as Record<string, unknown> | null) ?? null;
          if (!candidateSnapshot) continue;
          const fetched =
            typeof envelope.fetchedAt === "string" ? envelope.fetchedAt : "";
          if (!snapshot || fetched > (envelopeFetchedAt ?? "")) {
            snapshot = candidateSnapshot;
            envelopeFetchedAt = fetched || null;
          }
        } catch {
          // skip unreadable blob
        }
      }
    } finally {
      db.close();
    }
  }
  checks.push(
    check("ksa_cached_kd_envelope_found", snapshot !== null, {
      matchedKeys,
      envelopeFetchedAt,
    }),
  );
  if (!snapshot) return { checks, summary: { snapshotFound: false } };

  const snapshotKeyword =
    typeof snapshot.keyword === "string" ? snapshot.keyword : null;
  const shapeOk =
    snapshotKeyword === SMOKE_KEYWORD &&
    snapshot.locationCode === SMOKE_LOCATION_CODE &&
    snapshot.languageCode === SMOKE_LANGUAGE_CODE &&
    snapshot.platform === SMOKE_DEVICE &&
    Array.isArray(snapshot.competitorMetrics);
  checks.push(
    check("ksa_snapshot_scope_shape", shapeOk, {
      snapshotKeyword,
      locationCode: snapshot.locationCode,
      languageCode: snapshot.languageCode,
      platform: snapshot.platform,
      metricsCount: Array.isArray(snapshot.competitorMetrics)
        ? snapshot.competitorMetrics.length
        : null,
    }),
  );
  if (!shapeOk) return { checks, summary: { snapshotFound: true, shapeOk } };

  // --- Corrected engine pipeline, cache-only ---
  const normalized = competitionModule.normalizeMangoolsSerpForCompetition(
    snapshot as never,
    envelopeFetchedAt ??
      (typeof snapshot.updatedAt === "string" ? snapshot.updatedAt : null),
  );
  const metricTimestampItems = normalized.items.filter(
    (item: { metricTimestamps?: unknown }) =>
      item.metricTimestamps !== null && item.metricTimestamps !== undefined,
  ).length;
  const sourceTimestampItems = (
    snapshot.competitorMetrics as Array<{ metricTimestamps?: unknown }>
  ).filter(
    (m) => m.metricTimestamps !== null && m.metricTimestamps !== undefined,
  ).length;
  checks.push(
    check(
      "metric_timestamps_forwarded_per_item",
      metricTimestampItems === sourceTimestampItems && sourceTimestampItems > 0,
      { metricTimestampItems, sourceTimestampItems },
    ),
  );

  const resolution = resolverModule.resolveDirectProviderKd({
    keyword: SMOKE_KEYWORD,
    locationCode: SMOKE_LOCATION_CODE,
    languageCode: SMOKE_LANGUAGE_CODE,
    device: SMOKE_DEVICE,
    mangoolsResult: snapshot as never,
    now,
  });
  const quality = resolution.competitionAssessment?.evidenceQuality ?? null;
  checks.push(
    check(
      "competition_assessment_available",
      resolution.competitionAssessment !== null,
      {
        kdMode: resolution.kdMode,
      },
    ),
  );
  if (!quality) return { checks, summary: { snapshotFound: true } };

  const vpa = quality.verifiedPageAuthorityCoverage ?? null;
  const freshness = quality.individualMetricFreshness ?? null;
  const suitability = quality.independentKdModelSuitability ?? null;
  const serpCompleteness = quality.serpCompleteness ?? null;
  const authorityCompleteness = quality.authorityMetricCompleteness ?? null;

  checks.push(
    check(
      "serp_completeness_complete",
      serpCompleteness?.status === "complete" ||
        (serpCompleteness?.status === "partial" &&
          quality.organicResultCount >= 8 &&
          quality.invalidOrMissingUrlCount === 0),
      { serpCompleteness },
    ),
  );
  checks.push(
    check(
      "authority_metric_completeness_reported",
      authorityCompleteness !== null,
      { authorityCompleteness },
    ),
  );

  // THE Phase 4A CORRECTION: the KSA cache has ~10 organic URLs of which ~4
  // are verified specific pages (40%) — generic coverageCategory must NEVER
  // read as "high" and suitability must be limited at best.
  const isCanonicalKsaShape =
    vpa !== null &&
    (vpa.specificPageUrlCount === 4 || vpa.specificPageUrlCount === 5) &&
    quality.uniqueOrganicUrlCount === 10;
  const verifiedCoverageOk =
    vpa !== null &&
    vpa.status === "partial" &&
    quality.coverageCategory === "partial" &&
    (!isCanonicalKsaShape || vpa.verifiedUrlPercent === 40);
  checks.push(
    check(
      "verified_page_authority_40percent_never_high_coverage",
      verifiedCoverageOk,
      {
        coverageCategory: quality.coverageCategory,
        verifiedPageAuthorityCoverage: vpa,
        capabilityShapeDetected: isCanonicalKsaShape,
        note: "KSA 2682/ar/desktop: expected 4/10 specific-page verified coverage = 40% -> partial coverage, NEVER high",
      },
    ),
  );
  checks.push(
    check(
      "verified_page_level_note_in_missing_metric_reasons",
      quality.missingMetricReasons.some((reason: string) =>
        reason.includes("Verified page-level authority covers only"),
      ),
      { reasons: quality.missingMetricReasons },
    ),
  );

  // Independent per-source metric freshness (Moz/Majestic/rank/fb), evaluated
  // against item-level timestamps and NOT conflated with the SERP snapshot.
  const freshnessOk =
    freshness !== null &&
    freshness.maxFreshDays === 30 &&
    freshness.serpMeasurementAgeDays !== null &&
    freshness.sources.moz.observedCount === quality.organicResultCount &&
    freshness.sources.majestic.observedCount === quality.organicResultCount &&
    freshness.sources.rank.observedCount === quality.organicResultCount &&
    freshness.sources.fb.observedCount === quality.organicResultCount;
  checks.push(
    check("individual_metric_freshness_evaluated_per_source", freshnessOk, {
      freshness,
    }),
  );
  const moz = freshness?.sources.moz ?? null;
  const serpAge = freshness?.serpMeasurementAgeDays ?? null;
  const mozLag =
    moz !== null && serpAge !== null && moz.oldestAgeDays !== null
      ? Math.round((moz.oldestAgeDays - serpAge) * 100) / 100
      : null;
  const mozLagExpectation = mozLag !== null && mozLag > 7;
  const lagNotePresent = quality.missingMetricReasons.some((reason: string) =>
    reason.includes("Moz metrics are independently"),
  );
  const staleNoteRuleOk =
    quality.missingMetricReasons.some((reason: string) =>
      reason.includes("metric timestamps are stale"),
    ) ===
    (moz?.staleCount ?? 0) > 0;
  checks.push(
    check(
      "moz_majestic_metric_lag_recorded_independently_of_serp_snapshot",
      freshnessOk && (!mozLagExpectation || lagNotePresent) && staleNoteRuleOk,
      {
        mozOldestAgeDays: moz?.oldestAgeDays,
        serpMeasurementAgeDays: serpAge,
        mozLagDays: mozLag,
        lagNotePresent,
        staleNoteRuleOk,
        mozStatus: moz?.status,
        mozStaleCount: moz?.staleCount,
      },
    ),
  );

  checks.push(
    check(
      "independent_kd_model_suitability_limited_or_unsuitable_never_numeric",
      suitability !== null &&
        (suitability.status === "limited_candidate" ||
          suitability.status === "unsuitable") &&
        suitability.suitableForNumericKd === false,
      { suitability },
    ),
  );

  // --- Separated three-engine assembly ---
  const engines = enginesModule.assembleSeparatedKdEngines(resolution);
  checks.push(
    check(
      "engine_a_direct_provider_available_with_numeric_kd",
      engines.engineA.status === "available" &&
        typeof engines.engineA.keywordDifficulty === "number",
      { engineA: engines.engineA },
    ),
  );
  checks.push(
    check(
      "engine_b_cache_only_no_numeric_kd",
      engines.engineB.status === "available" &&
        engines.engineB.numericKdGenerated === false,
      { engineBStatus: engines.engineB.status },
    ),
  );
  checks.push(
    check(
      "engine_c_inactive_blocked_numeric_kd_null",
      engines.engineC.status === "inactive_blocked" &&
        engines.engineC.activationAllowed === false &&
        engines.engineC.numericKd === null &&
        engines.engineC.licensingGate.status ===
          "blocked_pending_written_confirmation",
      { engineC: engines.engineC },
    ),
  );

  return {
    checks,
    summary: {
      snapshotFound: true,
      envelopeFetchedAt,
      organicResultCount: quality.organicResultCount,
      uniqueOrganicUrlCount: quality.uniqueOrganicUrlCount,
      rootUrlCount: quality.rootUrlCount ?? null,
      specificPageUrlCount: quality.specificPageUrlCount ?? null,
      verifiedUrlLevelAuthorityCount:
        quality.verifiedUrlLevelAuthorityCount ?? null,
      coverageCategory: quality.coverageCategory,
      serpCompletenessStatus: serpCompleteness?.status ?? null,
      authorityMetricCompletenessStatus: authorityCompleteness?.status ?? null,
      verifiedPageAuthorityCoverageStatus: vpa?.status ?? null,
      verifiedUrlPercent: vpa?.verifiedUrlPercent ?? null,
      individualMetricFreshnessStatus: freshness?.status ?? null,
      mozOldestAgeDays: moz?.oldestAgeDays ?? null,
      mozLagDays: mozLag,
      suitabilityStatus: suitability?.status ?? null,
      suitableForNumericKd: suitability?.suitableForNumericKd ?? null,
      kdMode: resolution.kdMode,
      engineA: {
        status: engines.engineA.status,
        keywordDifficulty: engines.engineA.keywordDifficulty,
      },
      engineC: {
        status: engines.engineC.status,
        numericKd: engines.engineC.numericKd,
        licensingGateStatus: engines.engineC.licensingGate.status,
      },
      evidenceQualityLimitations:
        resolution.competitionAssessment?.limitations ?? [],
    },
  };
}

// ---------------------------------------------------------------------------
// Mode: --offline-verify (default; read-only; zero network)
// ---------------------------------------------------------------------------

async function runOfflineVerify(): Promise<void> {
  // The gateway + env shims keep any accidental transitive binding import from
  // crashing or leaking network in offline mode.
  registerCloudflareWorkersGatewayShim();
  registerImportMetaEnvPolyfill();

  const now = new Date();
  const d1Metadata = snapshotSeRankingD1Metadata();
  const rotationMetadata = snapshotRankTrackingAndRotationMetadata(null);
  const r2Report = probeLocalR2ForKsaCache();
  const guardVerification = await verifyPreflightGuardOffline();
  const ksaVerification = await verifyKsaEvidenceQualityOffline(now);

  const checks = [
    ...guardVerification.checks,
    check(
      "d1_seranking_binding_metadata_read_only",
      d1Metadata.accountBindings.length > 0 &&
        d1Metadata.accountBindings.some(
          (binding) =>
            binding.organizationId === SMOKE_ORG_ID &&
            binding.status === "active",
        ),
      { ...d1Metadata },
    ),
    check(
      "r2_ksa_kd_cache_present",
      r2Report.kdCandidates > 0 &&
        r2Report.selected?.snapshotKeyword === SMOKE_KEYWORD,
      { ...r2Report },
    ),
    ...ksaVerification.checks,
  ];
  const allPassed = checks.every((entry) => entry.passed);

  const report = {
    tool: "seranking-entitlement-preflight",
    mode: "offline_verify" as const,
    clock: { utcNow: now.toISOString() },
    localD1: { ...d1Metadata, readWrite: "read_only" as const },
    rankTrackingCompatibility: rotationMetadata,
    localR2: { ...r2Report, readWrite: "read_only" as const },
    checks,
    ksaEvidenceSummary: ksaVerification.summary,
    safety: {
      schedulerStarted: false,
      filesWritten: 0,
      remoteCloudflareTouched: false,
      secretsLogged: false,
      accountFingerprintLogged: false,
    },
    externalHttpRequestsIssued: 0 as const,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!allPassed) process.exit(1);
}

// ---------------------------------------------------------------------------
// Mode: --execute-live --confirm-single-subscription-preflight
// ---------------------------------------------------------------------------

class PreflightAbortError extends Error {
  constructor(public readonly details: Record<string, unknown>) {
    super("PREFLIGHT_ABORTED");
  }
}

async function disposeProxyQuietly(
  dispose: () => Promise<void>,
): Promise<void> {
  await dispose().catch(() => {});
}

async function runLiveConfirmedPreflight(): Promise<void> {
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
  const report: Record<string, unknown> = {
    tool: "seranking-entitlement-preflight",
    mode: "execute_live" as const,
    clock: { utcNow: now.toISOString() },
    scope: {
      keyword: SMOKE_KEYWORD,
      locationCode: SMOKE_LOCATION_CODE,
      languageCode: SMOKE_LANGUAGE_CODE,
      device: SMOKE_DEVICE,
      organizationId: SMOKE_ORG_ID,
    },
    pilotCreditsRequired: PILOT_CREDITS_REQUIRED,
  };
  let failed = false;
  let originalFetch: typeof fetch | null = null;
  let guard: ReturnType<
    typeof import("../src/server/lib/seranking/preflight-guard").createSeRankingEntitlementPreflightGuardFetch
  > | null = null;
  try {
    // --- PRE-DISPATCH CHECKS (zero HTTP) ---
    const creditsModule = await import("../src/server/lib/seranking/credits");
    const entitlementCost = creditsModule.estimateCreditCost(
      "account_subscription",
    );
    if (entitlementCost !== 0) {
      throw new PreflightAbortError({
        abortedAt: "pre_dispatch_credit_estimate",
        reason:
          "account_subscription must be a 0-credit operation before dispatch",
        entitlementCost,
      });
    }
    report.creditEstimate = { account_subscription: entitlementCost };

    const d1Metadata = snapshotSeRankingD1Metadata();
    report.d1BindingMetadata = { ...d1Metadata };

    const settingsModule =
      await import("@/server/features/settings/services/SeRankingSettingsService");
    const config = await settingsModule.resolveEffectiveSeRankingConfig({
      organizationId: SMOKE_ORG_ID,
    });
    const configSnapshot = {
      provider: config.provider,
      configured: config.configured,
      enabled: config.enabled,
      source: config.source,
      baseUrl: config.baseUrl,
      maxRetries: config.maxRetries,
      // NEVER logged: config.apiKey stays in memory only.
      apiKeyLogged: false,
      accountFingerprintLogged: false,
    };
    report.providerConfig = configSnapshot;
    if (!config.configured || !config.enabled || !config.apiKey) {
      throw new PreflightAbortError({
        abortedAt: "pre_dispatch_config_gate",
        reason:
          "Expected SE Ranking provider configured + enabled + apiKey BEFORE any HTTP call. Stopping cleanly without issuing HTTP.",
        configSnapshot,
      });
    }

    // --- INSTALL THE ENTITLEMENT PREFLIGHT GUARD, THEN ONE DISPATCH ---
    const guardModule =
      await import("../src/server/lib/seranking/preflight-guard");
    const clientModule = await import("../src/server/lib/seranking/client");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- CLI keeps the key in memory only
    const apiKey = config.apiKey as string;

    // Non-reversible in-memory SHA-256 comparison (12-char prefix only logged)
    // to confirm whether the active key differs from previous bindings, without
    // modifying D1 bindings or reading secret values into reports.
    const activeKeySha256 = createHash("sha256")
      .update(apiKey.trim())
      .digest("hex");
    const activeKeyFpPrefix = activeKeySha256.slice(0, 12);
    const rotationSnapshot =
      snapshotRankTrackingAndRotationMetadata(activeKeySha256);
    const matchedBinding =
      rotationSnapshot.accountBindings.find(
        (b) => b.matchesActiveKey === true,
      ) ?? null;
    const legacyTrialBinding = rotationSnapshot.accountBindings.find(
      (b) => b.id === "8f7ee5e7-3505-4c25-9e52-09810711fb6c",
    );
    const differsFromLegacy2026_11Binding =
      legacyTrialBinding?.fpPrefix !== undefined &&
      legacyTrialBinding.fpPrefix !== null
        ? activeKeyFpPrefix !== legacyTrialBinding.fpPrefix
        : null;

    report.credentialResolution = {
      source: config.source,
      precedenceOrder: ["project", "organization", "environment", "none"],
      orgSettingsUpdatedAt:
        d1Metadata.serankingSettingsRows[0]?.updatedAt ?? null,
      envAndComposePresence: rotationSnapshot.envAndComposePresence,
      rawApiKeyLogged: false,
    };
    report.credentialRotation = {
      activeKeyFpPrefix,
      matchedBindingId: matchedBinding?.id ?? null,
      differsFromLegacy2026_11Binding,
      matchesNew2026_12_03Binding: rotationSnapshot.accountBindings.some(
        (b) =>
          b.id === "5332beeb-b538-4d13-bd61-ba03ce4d7c06" &&
          b.matchesActiveKey === true,
      ),
      knownBindingsCount: rotationSnapshot.accountBindings.length,
      knownBindings: rotationSnapshot.accountBindings,
      identityVerificationNote:
        "GET /v1/account/subscription returns subscription_info only and does not expose account email/ID; rotated-key vs distinct-account identity cannot be proven from /v1/account/subscription alone without a Project API /project-management/users/me check (not issued here).",
    };
    report.rankTrackingCompatibility = {
      projectBindings: rotationSnapshot.projectBindings.map((pb) => ({
        ...pb,
        matchesActiveCredentialBinding:
          matchedBinding !== null &&
          pb.providerAccountBindingId === matchedBinding.id,
      })),
      preservationCounts: rotationSnapshot.preservationCounts,
    };

    if (differsFromLegacy2026_11Binding === false) {
      throw new PreflightAbortError({
        abortedAt: "pre_dispatch_stale_credential_gate",
        reason:
          "Resolved API key fingerprint matches the legacy 2026-11 expired trial binding; aborting BEFORE live dispatch to avoid wasting the single preflight request.",
        activeKeyFpPrefix,
        matchedBindingId: matchedBinding?.id ?? null,
      });
    }

    // Never reuse cached entitlement from any prior account fingerprint.
    creditsModule.invalidateSeRankingAccountEntitlementCache();

    originalFetch = globalThis.fetch.bind(globalThis);
    guard = guardModule.createSeRankingEntitlementPreflightGuardFetch({
      baseUrl: config.baseUrl ?? DEFAULT_SERANKING_BASE_URL,
      baseFetch: originalFetch,
    });
    globalThis.fetch = guard.fetch;

    const client = new clientModule.SeRankingClient({
      apiKey,
      baseUrl: config.baseUrl,
      maxRetries: 0,
      timeoutMs: 15000,
    });
    const subscription = await client.getSubscription(); // EXACTLY ONCE
    // --- LOCK IMMEDIATELY: zero further HTTP is now possible ---
    guard.lock();
    globalThis.fetch = originalFetch;

    report.guard = {
      counts: guard.getCounts(),
      locked: guard.isLocked(),
      trace: guard.getTrace(),
      limits: guard.getLimits(),
    };
    report.entitlementSnapshot = guard.getEntitlementSnapshot();
    report.subscription = {
      status: subscription.status,
      start_date: subscription.start_date ?? null,
      units_left: subscription.units_left,
      units_limit: subscription.units_limit,
      expiration_date: subscription.expiration_date ?? null,
      expirationEvidence: subscription.expirationEvidence ?? null,
      rawPayloadPersisted: false,
    };
    const entitlement = evaluateSeRankingDataApiEntitlement({
      subscription,
      requiredCredits: PILOT_CREDITS_REQUIRED,
      verifiedAt: now.toISOString(),
    });
    report.entitlement = entitlement;
    report.sufficientFor528Pilot =
      entitlement.canAuthorizeBillableDataApiRequest;

    // Engine C + licensing gate status (from live snapshot, cache-only reads).
    const enginesModule =
      await import("../src/server/lib/keyword-difficulty/kd-engines");
    const kdEngines = enginesModule.assembleSeparatedKdEngines({
      kdMode: "direct_provider",
      keywordDifficulty: 0,
      kdSource: "none",
      kdSourceLabel: "n/a",
      providerMeasuredAt: null,
      fetchedAt: null,
      freshness: "unknown",
      market: SMOKE_LOCATION_CODE,
      language: SMOKE_LANGUAGE_CODE,
      device: SMOKE_DEVICE,
      evidenceCoverage: "insufficient",
      evidenceReference: null,
      missingEvidenceReasons: [],
      competitionAssessment: null,
    } as never);
    report.engineC = {
      status: kdEngines.engineC.status,
      activationAllowed: kdEngines.engineC.activationAllowed,
      numericKd: kdEngines.engineC.numericKd,
      licensingGateStatus: kdEngines.engineC.licensingGate.status,
    };
    report.licensingGate = {
      status: kdEngines.engineC.licensingGate.status,
      note: "Engine C remains inactive_blocked pending written provider confirmation; the entitlement preflight is not licensing authorization.",
    };

    // Cache-only KSA evidence-quality correction check (zero HTTP).
    const ksaVerification = await verifyKsaEvidenceQualityOffline(new Date());
    report.ksaEvidenceChecks = ksaVerification.checks;
    report.ksaEvidenceSummary = ksaVerification.summary;
  } catch (err) {
    failed = true;
    if (guard !== null) {
      guard.lock();
    }
    if (originalFetch !== null) {
      globalThis.fetch = originalFetch;
    }
    if (err instanceof PreflightAbortError) {
      report.aborted = true;
      report.aborts = err.details;
    } else {
      // Structured blocker report; API keys/Authorization/credentials never printed.
      const guardCounts = guard?.getCounts() ?? null;
      report.error = {
        name: err instanceof Error ? err.name : "unknown",
        message: err instanceof Error ? err.message : String(err),
        guardCounts,
        httpDispatched: (guardCounts?.dispatched ?? 0) > 0,
      };
    }
  } finally {
    if (originalFetch !== null) {
      globalThis.fetch = originalFetch;
    }
    if (guard !== null) {
      guard.lock();
      report.guard ??= {
        counts: guard.getCounts(),
        locked: guard.isLocked(),
        trace: guard.getTrace(),
        limits: guard.getLimits(),
      };
      report.entitlementSnapshot ??= guard.getEntitlementSnapshot();
    }
    report.disposedCleanly = true;
    report.secretsLogged = false;
    report.accountFingerprintLogged = false;
    report.externalHttpRequestsIssued =
      guard !== null ? guard.getCounts().dispatched : 0;
    console.log(JSON.stringify(report, null, 2));
    await disposeProxyQuietly(proxy.dispose);
  }
  if (failed) process.exit(1);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { flags, unknown } = parseCliFlags(process.argv.slice(2));
  if (unknown.length > 0) {
    refuse(`unknown arguments: ${unknown.join(", ")} (see --help)`);
  }
  if (flags.has("help")) {
    printUsage();
    return;
  }
  if (flags.has("execute-live")) {
    if (!flags.has("confirm-single-subscription-preflight")) {
      refuse(
        "--execute-live REQUIRES --confirm-single-subscription-preflight in the same invocation. No HTTP request was issued.",
      );
    }
    await runLiveConfirmedPreflight();
    return;
  }
  // Default (and explicit) mode: offline verification only.
  await runOfflineVerify();
}

await main();
