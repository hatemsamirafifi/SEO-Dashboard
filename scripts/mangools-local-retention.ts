/**
 * Phase 3B Part 2 — LOCAL-ONLY Mangools R2 evidence retention maintenance CLI.
 *
 * SAFETY CONTRACT (read before touching):
 * - Dry-run is the DEFAULT. Zero CLI flags => read-only scan + JSON report.
 *   Dry-run opens the local Wrangler R2 SQLite state with
 *   `DatabaseSync(path, { readOnly: true })` (built-in `node:sqlite`), writes
 *   ZERO files, starts NO scheduler, configures NO remote Cloudflare lifecycle
 *   rule, and issues ZERO network requests.
 * - Real mutations are LOCAL-ONLY and require BOTH `--apply` AND
 *   `--confirm-local-r2-mutation` in the same invocation. Only the local
 *   Wrangler miniflare state under `.wrangler/state/v3/r2/` is ever touched:
 *   bucket rows in `miniflare-R2BucketObject/*.sqlite` and value blobs under
 *   `open-seo/blobs/`. Remote R2 is structurally unreachable from here.
 * - Any remote/Cloudflare-ish flag (`--remote`, `--cloudflare`, `--lifecycle`,
 *   `--scheduler`, ...) is refused.
 * - Only the authorized Mangools evidence namespaces are ever proposed for
 *   mutation (`mangools:serp-evidence:v1:*`, `mangools:kd:*`, with or without
 *   the `dataforseo-cache/` R2 prefix); every other namespace is strictly
 *   skipped — see `src/server/lib/mangools/retention-maintenance.ts`.
 *
 * Usage:
 *   pnpm run maintenance:mangools-retention:dry-run
 *   pnpm exec tsx scripts/mangools-local-retention.ts              [dry-run]
 *   pnpm exec tsx scripts/mangools-local-retention.ts --apply --confirm-local-r2-mutation
 *   pnpm exec tsx scripts/mangools-local-retention.ts --help
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type {
  MangoolsRetentionApplyReport,
  MangoolsRetentionObject,
  MangoolsRetentionStorageAdapter,
} from "../src/server/lib/mangools/retention-maintenance";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const R2_STATE_DIR = path.join(REPO_ROOT, ".wrangler", "state", "v3", "r2");
const BUCKET_OBJECTS_DIR = path.join(R2_STATE_DIR, "miniflare-R2BucketObject");
const BLOB_DIR = path.join(R2_STATE_DIR, "open-seo", "blobs");

const BOOLEAN_FLAGS = new Set([
  "help",
  "dry-run",
  "apply",
  "confirm-local-r2-mutation",
]);
const VALUE_FLAGS = new Set([
  "allowed-keys",
  "allowlist-file",
  "expected-org",
  "expected-project",
  "expected-account",
]);
const REMOTE_FLAGS = new Set([
  "remote",
  "cloudflare",
  "cf",
  "worker",
  "workers",
  "prod",
  "production",
  "deploy",
  "lifecycle",
  "lifecycle-rule",
  "scheduled",
  "scheduler",
]);
/**
 * `src/server/lib/mangools/{cache,credits,...}.ts` transitively imports the
 * workerd-only `cloudflare:workers` module. Outside a Workers runtime, Node's
 * loader resolves it to this stub (env is never read by this CLI: nothing here
 * calls R2/DB functions from those modules — only their pure helpers run).
 */
const CLOUDFLARE_WORKERS_NODE_SHIM = `export function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") {
    return {
      url: "data:text/javascript,export const env={};export const waitUntil=()=>{};export default { env, waitUntil };",
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}`;

function registerCloudflareWorkersNodeShim(): void {
  register(
    `data:text/javascript,${encodeURIComponent(CLOUDFLARE_WORKERS_NODE_SHIM)}`,
    import.meta.url,
  );
}

function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseCliArgs(argv: string[]): {
  flags: Map<string, string | true>;
  unknown: string[];
} {
  const flags: Map<string, string | true> = new Map();
  const unknown: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith("--")) {
      unknown.push(token);
      continue;
    }
    const bare = token.slice(2);
    const separator = bare.indexOf("=");
    if (separator === -1) {
      if (BOOLEAN_FLAGS.has(bare) || REMOTE_FLAGS.has(bare)) {
        flags.set(bare, true);
      } else if (VALUE_FLAGS.has(bare)) {
        const nextVal = argv[i + 1];
        if (nextVal !== undefined && !nextVal.startsWith("--")) {
          flags.set(bare, nextVal);
          i += 1;
        } else {
          unknown.push(`--${bare} (missing value)`);
        }
      } else {
        flags.set(bare, true);
      }
      continue;
    }
    flags.set(bare.slice(0, separator), bare.slice(separator + 1));
  }
  return { flags, unknown };
}

function validateCliFlags(flags: Map<string, string | true>): void {
  for (const [name, value] of flags) {
    if (REMOTE_FLAGS.has(name)) {
      refuse(
        `Refused: --${name} is a remote/Cloudflare mode; this tool is LOCAL-ONLY by design.`,
      );
    }
    if (BOOLEAN_FLAGS.has(name)) {
      if (value !== true) {
        refuse(
          `Refused: --${name} is a presence-only flag; do not pass a value.`,
        );
      }
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      if (typeof value !== "string" || value.trim().length === 0) {
        refuse(`Refused: --${name} requires a non-empty value.`);
      }
      continue;
    }
    refuse(`Refused: unsupported flag --${name}. Run with --help for usage.`);
  }
}

function resolveAllowedKeysFromFlags(
  flags: Map<string, string | true>,
): string[] | undefined {
  const keys: string[] = [];
  let hasAllowlistFlag = false;
  const rawInline = flags.get("allowed-keys");
  if (typeof rawInline === "string") {
    hasAllowlistFlag = true;
    for (const part of rawInline.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) keys.push(trimmed);
    }
  }
  const allowlistFile = flags.get("allowlist-file");
  if (typeof allowlistFile === "string") {
    hasAllowlistFlag = true;
    if (!existsSync(allowlistFile)) {
      refuse(`Refused: --allowlist-file not found: ${allowlistFile}`);
    }
    const raw = readFileSync(allowlistFile, "utf8").trim();
    if (raw.startsWith("[")) {
      const parsed: unknown = JSON.parse(raw) as unknown;
      if (
        !Array.isArray(parsed) ||
        !parsed.every((v) => typeof v === "string")
      ) {
        refuse(
          `Refused: --allowlist-file ${allowlistFile} must be a JSON string array or newline list.`,
        );
      }
      for (const item of parsed) {
        const trimmed = item.trim();
        if (trimmed.length > 0) keys.push(trimmed);
      }
    } else {
      for (const line of raw.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed.length > 0 && !trimmed.startsWith("#")) keys.push(trimmed);
      }
    }
  }
  if (!hasAllowlistFlag) return undefined;
  const deduped = [...new Set(keys)];
  if (deduped.length === 0) {
    refuse(
      "Refused: allowlist flag was provided but resolved to zero allowed keys.",
    );
  }
  return deduped;
}

function resolveExpectedScopeFromFlags(
  flags: Map<string, string | true>,
):
  | { organizationId?: string; projectId?: string; accountFingerprint?: string }
  | undefined {
  const org = flags.get("expected-org");
  const proj = flags.get("expected-project");
  const acct = flags.get("expected-account");
  if (
    typeof org !== "string" &&
    typeof proj !== "string" &&
    typeof acct !== "string"
  ) {
    return undefined;
  }
  return {
    ...(typeof org === "string" ? { organizationId: org.trim() } : {}),
    ...(typeof proj === "string" ? { projectId: proj.trim() } : {}),
    ...(typeof acct === "string" ? { accountFingerprint: acct.trim() } : {}),
  };
}

function printUsage(): void {
  console.log(
    [
      "Mangools local-R2 evidence retention maintenance (LOCAL ONLY, dry-run by default)",
      "",
      "Usage:",
      "  pnpm run maintenance:mangools-retention:dry-run",
      "      # dry-run: read-only scan + JSON report (no writes, no scheduler)",
      "  tsx scripts/mangools-local-retention.ts --apply --confirm-local-r2-mutation [--allowed-keys k1,k2 | --allowlist-file path]",
      "      # LOCAL-ONLY mutations against .wrangler/state/v3/r2/ (no remote R2)",
      "  tsx scripts/mangools-local-retention.ts --help",
      "",
      "Flags:",
      "  --dry-run                       Keep dry-run mode (default even when omitted)",
      "  --apply                         Request LOCAL mutation; requires",
      "                                  --confirm-local-r2-mutation in the same invocation",
      "  --confirm-local-r2-mutation     Explicit local-mutation confirmation",
      "  --allowed-keys <k1,k2,...>      Exact comma-separated allowlist of keys to mutate",
      "  --allowlist-file <path>         Path to JSON array or newline-delimited allowlist",
      "  --expected-org <orgId>          Require matching organizationId scope on mutations",
      "  --expected-project <projectId>  Require matching projectId scope on mutations",
      "  --expected-account <acctHash>   Require matching accountFingerprint on mutations",
      "  --help                          Show this help and exit",
      "",
      "Dry-run guarantees:",
      "  - Opens .wrangler/state/v3/r2/miniflare-R2BucketObject/*.sqlite with",
      "    { readOnly: true } via the built-in node:sqlite module",
      "  - Zero files written; blobs under open-seo/blobs/ are only READ",
      "  - Zero HTTP requests; starts no scheduler; configures no remote Cloudflare",
      "    lifecycle rule; never touches remote R2",
      "  - Proposes mutations ONLY for mangools:serp-evidence:v1:* and mangools:kd:*",
    ].join("\n"),
  );
}

type BucketObjectRow = {
  key: string;
  blobId: string;
  customMetadataExpiresAt: string | null;
};

function findBucketSqliteDatabase(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const candidates = readdirSync(dir)
    .filter((entry) => entry.endsWith(".sqlite") && entry !== "metadata.sqlite")
    .sort();
  for (const entry of candidates) {
    const candidate = path.join(dir, entry);
    try {
      const db = new DatabaseSync(candidate, { readOnly: true });
      const hasObjectsTable = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_mf_objects'",
        )
        .get();
      db.close();
      if (hasObjectsTable !== undefined) return candidate;
    } catch {
      // Keep probing other .sqlite candidates.
    }
  }
  return null;
}

function parseCustomMetadataExpiresAt(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw) as unknown;
    if (parsed !== null && typeof parsed === "object") {
      const expiresAt = (parsed as { expiresAt?: unknown }).expiresAt;
      return typeof expiresAt === "string" ? expiresAt : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Read-only snapshot of every local R2 object (bucket row + value blob). */
function loadLocalR2Objects(sqlitePath: string): {
  objects: Array<MangoolsRetentionObject>;
  rowsRead: number;
  missingBlobFiles: number;
} {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT key, blob_id, custom_metadata FROM _mf_objects ORDER BY key",
      )
      .all();
    const objects: Array<MangoolsRetentionObject> = [];
    const rowsSnapshot: Array<BucketObjectRow> = [];
    for (const row of rows) {
      const key: string | null = typeof row.key === "string" ? row.key : null;
      const blobId: string | null =
        typeof row.blob_id === "string" ? row.blob_id : null;
      if (key === null || blobId === null) continue;
      const metadataRaw: string | null =
        typeof row.custom_metadata === "string" ? row.custom_metadata : null;
      rowsSnapshot.push({
        key,
        blobId,
        customMetadataExpiresAt: parseCustomMetadataExpiresAt(metadataRaw),
      });
    }
    let missingBlobFiles = 0;
    for (const row of rowsSnapshot) {
      const blobPath = path.join(BLOB_DIR, row.blobId);
      if (!existsSync(blobPath)) {
        missingBlobFiles += 1;
        objects.push({
          key: row.key,
          rawJson: "",
          customMetadataExpiresAt: null,
        });
        continue;
      }
      objects.push({
        key: row.key,
        rawJson: readFileSync(blobPath, "utf8"),
        customMetadataExpiresAt: row.customMetadataExpiresAt,
      });
    }
    return { objects, rowsRead: rows.length, missingBlobFiles };
  } finally {
    db.close();
  }
}

/**
 * LOCAL-ONLY mutation adapter over Wrangler's miniflare R2 SQLite state.
 * Touches bucket rows + their local blob files only. R2 soft-TTL custom
 * metadata rows are left untouched: the 24h policy is enforced in-app from
 * fetchTimestamp, not from storage metadata.
 */
function createLocalMutationAdapter(sqlitePath: string): {
  adapter: MangoolsRetentionStorageAdapter;
  close(): void;
} {
  const db = new DatabaseSync(sqlitePath);
  // Fail-closed against concurrent local writers: never block indefinitely on a write lock.
  db.exec("PRAGMA busy_timeout = 0;");
  db.exec("BEGIN IMMEDIATE;");
  let released = false;
  const selectBlobId = db.prepare(
    "SELECT blob_id FROM _mf_objects WHERE key = ?",
  );
  const selectRow = db.prepare(
    "SELECT blob_id, custom_metadata FROM _mf_objects WHERE key = ?",
  );
  const readLocalBlobId = (key: string): string | null => {
    const row = selectBlobId.get(key);
    if (row === undefined) return null;
    return typeof row.blob_id === "string" ? row.blob_id : null;
  };
  const removeLocalBlob = (blobId: string): void => {
    const blobPath = path.join(BLOB_DIR, blobId);
    if (existsSync(blobPath)) rmSync(blobPath);
  };
  const adapter: MangoolsRetentionStorageAdapter = {
    async read(key: string): Promise<MangoolsRetentionObject | null> {
      const row = selectRow.get(key);
      if (row === undefined) return null;
      const blobId = typeof row.blob_id === "string" ? row.blob_id : null;
      if (blobId === null) return null;
      const blobPath = path.join(BLOB_DIR, blobId);
      if (!existsSync(blobPath)) return null;
      const metadataRaw =
        typeof row.custom_metadata === "string" ? row.custom_metadata : null;
      return {
        key,
        rawJson: readFileSync(blobPath, "utf8"),
        customMetadataExpiresAt: parseCustomMetadataExpiresAt(metadataRaw),
      };
    },
    async delete(key: string): Promise<void> {
      const blobId = readLocalBlobId(key);
      db.prepare("DELETE FROM _mf_objects WHERE key = ?").run(key);
      if (blobId !== null) removeLocalBlob(blobId);
    },
    async put(key: string, json: string): Promise<void> {
      const blobId = readLocalBlobId(key);
      if (blobId === null) {
        throw new Error(`Refused to rewrite a missing local object: ${key}`);
      }
      writeFileSync(path.join(BLOB_DIR, blobId), json, "utf8");
      db.prepare("UPDATE _mf_objects SET size = ? WHERE key = ?").run(
        Buffer.byteLength(json, "utf8"),
        key,
      );
    },
  };
  return {
    adapter,
    close: () => {
      if (released) return;
      released = true;
      try {
        db.exec("COMMIT;");
      } catch {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // ignore rollback error on close
        }
      } finally {
        db.close();
      }
    },
  };
}

async function main(): Promise<void> {
  registerCloudflareWorkersNodeShim();
  const { flags, unknown } = parseCliArgs(process.argv.slice(2));

  if (flags.get("help") === true) {
    printUsage();
    process.exit(0);
  }
  if (unknown.length > 0) {
    refuse(
      `Refused: unsupported argument(s): ${unknown.join(" ")}. Run with --help for usage.`,
    );
  }
  validateCliFlags(flags);
  const requestedDryRun = flags.get("dry-run") === true;
  const requestedApply = flags.get("apply") === true;
  const requestedConfirmation = flags.get("confirm-local-r2-mutation") === true;
  if (requestedApply && !requestedConfirmation) {
    refuse(
      "Refused: --apply requires --confirm-local-r2-mutation in the same invocation.",
    );
  }
  if (requestedConfirmation && !requestedApply) {
    refuse(
      "Refused: --confirm-local-r2-mutation is only meaningful together with --apply.",
    );
  }
  const localApplyRequested = requestedApply && requestedConfirmation;
  const dryRun = !localApplyRequested || requestedDryRun;
  const allowedKeys = resolveAllowedKeysFromFlags(flags);
  const expectedScope = resolveExpectedScopeFromFlags(flags);

  const { planMangoolsRetentionMaintenance, applyMangoolsRetentionPlan } =
    await import("../src/server/lib/mangools/retention-maintenance");

  const sqlitePath: string | null =
    findBucketSqliteDatabase(BUCKET_OBJECTS_DIR);
  if (sqlitePath === null) {
    refuse(
      `Refused: no local Wrangler R2 bucket SQLite (_mf_objects) found under ${BUCKET_OBJECTS_DIR}.`,
    );
  }
  const { objects, rowsRead, missingBlobFiles } =
    loadLocalR2Objects(sqlitePath);
  const plan = planMangoolsRetentionMaintenance(objects);

  let applyResult: Pick<
    MangoolsRetentionApplyReport,
    | "mutationsApplied"
    | "deletedKeys"
    | "rewrittenKeys"
    | "skippedChangedKeys"
    | "skippedScopeMismatchKeys"
    | "skippedNotExpiredKeys"
  > = {
    mutationsApplied: 0,
    deletedKeys: [],
    rewrittenKeys: [],
    skippedChangedKeys: [],
    skippedScopeMismatchKeys: [],
    skippedNotExpiredKeys: [],
  };
  if (!dryRun) {
    if (!existsSync(BLOB_DIR)) {
      refuse(
        `Refused: local blob directory ${BLOB_DIR} does not exist; aborting mutation.`,
      );
    }
    const { adapter, close } = createLocalMutationAdapter(sqlitePath);
    try {
      applyResult = await applyMangoolsRetentionPlan(plan, adapter, {
        dryRun: false,
        confirmLocalMutation: true,
        ...(allowedKeys ? { allowedKeys } : {}),
        ...(expectedScope ? { expectedScope } : {}),
      });
    } finally {
      close();
    }
  }

  const report = {
    tool: "maintenance:mangools-retention",
    mode: dryRun ? ("dry_run" as const) : ("local_apply" as const),
    storage: {
      kind: "local_wrangler_r2_sqlite" as const,
      bucketObjectsSqlite: sqlitePath,
      blobDir: BLOB_DIR,
      readOnlySqliteOpened: dryRun,
    },
    guards: {
      allowedKeys: allowedKeys ?? null,
      expectedScope: expectedScope ?? null,
    },
    plan: {
      dryRunDefault: plan.dryRunDefault,
      evaluatedAt: plan.evaluatedAt,
      totalScanned: plan.totalScanned,
      authorizedInspectedCount: plan.authorizedInspectedCount,
      skippedUnrelatedCount: plan.skippedUnrelatedCount,
      skippedUnrelatedByPrefix: plan.skippedUnrelatedByPrefix,
      proposedMutations: plan.proposedMutations,
      activeItems: plan.activeItems,
      alreadyCleanItems: plan.alreadyCleanItems,
      parseErrorItems: plan.parseErrorItems,
    },
    read: {
      bucketObjectRows: rowsRead,
      missingBlobFiles,
    },
    mutationsApplied: dryRun ? 0 : applyResult.mutationsApplied,
    deletedKeys: dryRun ? [] : applyResult.deletedKeys,
    rewrittenKeys: dryRun ? [] : applyResult.rewrittenKeys,
    skippedChangedKeys: dryRun ? [] : applyResult.skippedChangedKeys,
    skippedScopeMismatchKeys: dryRun
      ? []
      : applyResult.skippedScopeMismatchKeys,
    skippedNotExpiredKeys: dryRun ? [] : applyResult.skippedNotExpiredKeys,
    schedulerStarted: false,
    remoteLifecycleRuleConfigured: false,
    externalHttpRequestsIssued: 0,
    ...(dryRun && localApplyRequested
      ? {
          note: "Contradictory invocation: --apply/--confirm-local-r2-mutation were ignored because --dry-run was also passed.",
        }
      : {}),
  };
  console.log(JSON.stringify(report, null, 2));
}

await main();
