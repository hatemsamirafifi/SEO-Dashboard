/**
 * Phase 4F Task 2 — Historical Phase 4D 528-credit billing recovery CLI.
 *
 * SAFETY CONTRACT:
 * - DRY-RUN IS THE DEFAULT. Zero flags (or `--dry-run`) reads the Phase 4D
 *   live pilot artifact, validates it, resolves the account key from the
 *   read-only local Wrangler D1 SQLite (or a labeled placeholder), and prints
 *   a structured JSON plan. ZERO storage writes, ZERO live HTTP requests,
 *   scheduler NOT started.
 * - `--apply` REQUIRES `--confirm-historical-recovery` in the same
 *   invocation; anything else is refused. `--apply` performs ZERO live HTTP
 *   requests and only ever writes the durable billing-reconciliation record
 *   (local R2 CAS binding when available).
 * - Any remote/Cloudflare-ish flag (`--remote`, `--cloudflare`, ...) is refused.
 * - No secret is ever printed: only SHA-256 fingerprint prefixes / full
 *   non-reversible fingerprint hashes.
 *
 * Usage:
 *   pnpm exec tsx scripts/seranking-historical-recovery.ts --dry-run --input <artifact.json>
 *   pnpm exec tsx scripts/seranking-historical-recovery.ts --apply --confirm-historical-recovery --input <artifact.json>
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const WRANGLER_STATE_DIR = path.join(REPO_ROOT, ".wrangler", "state", "v3");
const D1_OBJECT_DIR = path.join(
  WRANGLER_STATE_DIR,
  "d1",
  "miniflare-D1DatabaseObject",
);
const R2_BLOB_DIR = path.join(WRANGLER_STATE_DIR, "r2", "open-seo", "blobs");

const BOOLEAN_FLAGS = new Set([
  "help",
  "dry-run",
  "apply",
  "confirm-historical-recovery",
]);
const VALUE_FLAGS = new Set(["input", "billing-account-key"]);
const REMOTE_FLAGS = new Set([
  "remote",
  "cloudflare",
  "cf",
  "prod",
  "production",
  "deploy",
  "live",
  "execute-live",
  "scheduler",
  "scheduled",
]);

/**
 * `src/server/lib/seranking/*` transitively imports the workerd-only
 * `cloudflare:workers` module (dynamic only). Outside a Workers runtime,
 * Node's loader resolves it to this stub. `env.R2` stays undefined in dry-run
 * so all storage resolution stays on the in-memory fallback (never written).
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
  const flags = new Map<string, string | true>();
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
        unknown.push(token);
      }
      continue;
    }
    const name = bare.slice(0, separator);
    if (VALUE_FLAGS.has(name)) flags.set(name, bare.slice(separator + 1));
    else if (BOOLEAN_FLAGS.has(name) || REMOTE_FLAGS.has(name))
      flags.set(name, bare.slice(separator + 1));
    else unknown.push(token);
  }
  return { flags, unknown };
}

function validateCliFlags(flags: Map<string, string | true>): void {
  for (const [name, value] of flags) {
    if (REMOTE_FLAGS.has(name)) {
      refuse(
        `Refused: --${name} is a remote/live mode; this tool is offline-only by design.`,
      );
    }
    if (BOOLEAN_FLAGS.has(name) && value !== true) {
      refuse(
        `Refused: --${name} is a presence-only flag; do not pass a value.`,
      );
    }
  }
}

function printUsage(): void {
  console.log(
    [
      "SE Ranking historical Phase 4D 528-credit billing recovery (offline, dry-run by default)",
      "",
      "Usage:",
      "  tsx scripts/seranking-historical-recovery.ts --dry-run --input <artifact.json>",
      "      # validate + plan; zero storage writes, zero HTTP requests",
      "  tsx scripts/seranking-historical-recovery.ts --apply --confirm-historical-recovery --input <artifact.json>",
      "      # import the 528 committed spend into the durable billing-reconciliation ledger",
      "",
      "Flags:",
      "  --dry-run                      Keep dry-run mode (default even when omitted)",
      "  --apply                        Request the import; requires --confirm-historical-recovery",
      "  --confirm-historical-recovery  Explicit import confirmation",
      "  --billing-account-key <key>    Optional canonical billing account key (shared subscription)",
      "  --input <path>                 Path to the Phase 4D live pilot artifact JSON",
      "  --help                         Show this help and exit",
    ].join("\n"),
  );
}

type AccountBindingRow = {
  id: string;
  organization_id: string;
  status: string | null;
  fp_prefix: string | null;
  account_fingerprint: string | null;
};

function findD1SqlitePath(): string | null {
  if (!existsSync(D1_OBJECT_DIR)) return null;
  const candidates = readdirSync(D1_OBJECT_DIR).filter(
    (entry) => entry.endsWith(".sqlite") && entry !== "metadata.sqlite",
  );
  for (const entry of candidates) {
    const candidate = path.join(D1_OBJECT_DIR, entry);
    try {
      const db = new DatabaseSync(candidate, { readOnly: true });
      try {
        const hasTable = db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'se_ranking_account_bindings'",
          )
          .get();
        if (hasTable !== undefined) return candidate;
      } finally {
        db.close();
      }
    } catch {
      // keep probing other sqlite candidates
    }
  }
  return null;
}

/**
 * Resolve the full account key (SHA-256 fingerprint) from the read-only local
 * Wrangler D1 SQLite by matching the artifact's 12-char fingerprint prefix
 * against active bindings. Never prints or stores the API secret itself.
 */
function resolveAccountKeyFromLocalD1(input: {
  fpPrefix: string;
  expectedBindingId: string;
  organizationId: string;
}): {
  accountKey: string;
  accountKeySource: string;
  matchedBindingId: string | null;
  credentialFingerprint: string | null;
  activeOrganizationBindings: Array<{
    id: string;
    fpPrefix: string | null;
    status: string | null;
  }>;
  d1ResolutionNote: string;
} {
  const sqlitePath = findD1SqlitePath();
  if (sqlitePath === null) {
    return {
      accountKey: `fpPrefix:${input.fpPrefix}`,
      accountKeySource: "fp_prefix_placeholder",
      matchedBindingId: null,
      credentialFingerprint: null,
      activeOrganizationBindings: [],
      d1ResolutionNote:
        "local D1 SQLite not found; full fingerprint unresolved in dry-run — using the labeled fpPrefix placeholder",
    };
  }
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT id, organization_id, status, substr(account_fingerprint, 1, 12) AS fp_prefix, account_fingerprint
         FROM se_ranking_account_bindings`,
      )
      .all() as unknown as AccountBindingRow[];
    const orgActive = rows
      .filter(
        (row) =>
          row.organization_id === input.organizationId &&
          row.status === "active",
      )
      .map((row) => ({
        id: row.id,
        fpPrefix: row.fp_prefix,
        status: row.status,
      }));
    const matches = rows.filter(
      (row) =>
        row.fp_prefix === input.fpPrefix &&
        typeof row.account_fingerprint === "string" &&
        row.account_fingerprint.length > 0,
    );
    const active = matches.find((row) => row.status === "active") ?? matches[0];
    if (!active) {
      return {
        accountKey: `fpPrefix:${input.fpPrefix}`,
        accountKeySource: "fp_prefix_placeholder",
        matchedBindingId: null,
        credentialFingerprint: null,
        activeOrganizationBindings: orgActive,
        d1ResolutionNote:
          "no matching binding in local D1 for the artifact fingerprint prefix; using the labeled fpPrefix placeholder",
      };
    }
    return {
      accountKey: active.account_fingerprint as string,
      accountKeySource: "local_d1_binding",
      matchedBindingId: active.id,
      credentialFingerprint: active.account_fingerprint as string,
      activeOrganizationBindings: orgActive,
      d1ResolutionNote:
        active.id === input.expectedBindingId
          ? "full fingerprint resolved from the matching active local D1 binding"
          : "full fingerprint resolved from a local D1 binding whose id differs from the artifact's matchedActiveBinding",
    };
  } finally {
    db.close();
  }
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

  const inputPath =
    typeof flags.get("input") === "string"
      ? (flags.get("input") as string)
      : null;
  if (!inputPath) {
    refuse(
      "Refused: --input <path> is required (the Phase 4D live pilot artifact JSON).",
    );
  }
  if (!existsSync(inputPath)) {
    refuse(`Refused: artifact file not found: ${inputPath}`);
  }

  const requestedApply = flags.get("apply") === true;
  const requestedConfirmation =
    flags.get("confirm-historical-recovery") === true;
  const requestedDryRun = flags.get("dry-run") === true;
  if (requestedApply && !requestedConfirmation) {
    refuse(
      "Refused: --apply requires --confirm-historical-recovery in the same invocation. Zero storage writes performed.",
    );
  }
  if (requestedConfirmation && !requestedApply) {
    refuse(
      "Refused: --confirm-historical-recovery is only meaningful together with --apply.",
    );
  }
  const dryRun = !requestedApply || requestedDryRun;

  const recoveryModule =
    await import("../src/server/lib/seranking/historical-billing-recovery");
  const rawArtifact = readFileSync(inputPath, "utf8");
  const artifact =
    recoveryModule.parseHistoricalPhase4dPilotArtifact(rawArtifact);

  const accountResolution = resolveAccountKeyFromLocalD1({
    fpPrefix: artifact.credentialResolution.fpPrefix,
    expectedBindingId: artifact.credentialResolution.matchedActiveBinding,
    organizationId: artifact.coverageReport.organizationId,
  });
  const explicitBillingKey =
    typeof flags.get("billing-account-key") === "string"
      ? (flags.get("billing-account-key") as string).trim()
      : undefined;
  const effectiveAccountKey =
    explicitBillingKey || accountResolution.accountKey;
  const effectiveAccountKeySource = explicitBillingKey
    ? "cli_billing_account_key"
    : accountResolution.accountKeySource;

  if (dryRun) {
    const plan = recoveryModule.planHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: effectiveAccountKey,
      accountKeySource: effectiveAccountKeySource,
    });
    console.log(
      JSON.stringify(
        {
          tool: "seranking-historical-recovery",
          mode: "dry_run",
          input: inputPath,
          artifactValidated: true,
          accountKeyResolution: {
            accountKey: plan.accountKey,
            accountKeySource: plan.accountKeySource,
            matchedBindingId: accountResolution.matchedBindingId,
            activeOrganizationBindingsCount:
              accountResolution.activeOrganizationBindings.length,
            activeOrganizationBindings:
              accountResolution.activeOrganizationBindings,
            note: accountResolution.d1ResolutionNote,
          },
          plan,
          applied: false,
          storageWritten: false,
          liveApiRequestsIssued: 0,
        },
        null,
        2,
      ),
    );
    return;
  }

  const { findLocalWranglerR2SqlitePath, createLocalWranglerR2CasStorage } =
    await import("../src/server/lib/local-wrangler-r2-cas");
  const r2SqlitePath = findLocalWranglerR2SqlitePath(REPO_ROOT);
  if (r2SqlitePath === null) {
    refuse(
      `Refused: no local Wrangler R2 bucket SQLite (_mf_objects) found under ${WRANGLER_STATE_DIR}; cannot write durable ledger fail-closed.`,
    );
  }
  const storage = createLocalWranglerR2CasStorage({
    sqlitePath: r2SqlitePath,
    blobDir: R2_BLOB_DIR,
  });

  const result = await recoveryModule.importHistoricalPhase4dBillingRecovery({
    artifact,
    accountKey: accountResolution.accountKey,
    accountKeySource: effectiveAccountKeySource,
    ...(explicitBillingKey ? { billingAccountKey: explicitBillingKey } : {}),
    ...(accountResolution.credentialFingerprint
      ? { credentialFingerprint: accountResolution.credentialFingerprint }
      : {}),
    dryRun: false,
    confirmHistoricalImport: true,
    storage,
  });
  const billingRecon =
    await import("../src/server/lib/seranking/billing-reconciliation");
  const creditLedger =
    await import("../src/server/lib/seranking/durable-credit-ledger");
  const verifyNow = new Date(`${result.plan.monthKey}-15T00:00:00.000Z`);
  const gateReadback = await billingRecon.getSeRankingBillingReconciliationGate(
    result.plan.organizationId,
    result.plan.accountKey,
    storage,
    { requireDurableStorage: true, now: verifyNow },
  );
  const ledgerReadback = await creditLedger.getDurableCreditLedgerExposure({
    organizationId: result.plan.organizationId,
    accountKey: result.plan.accountKey,
    monthKey: result.plan.monthKey,
    now: verifyNow,
    storage,
    requireDurableStorage: true,
  });

  console.log(
    JSON.stringify(
      {
        tool: "seranking-historical-recovery",
        mode: "apply",
        input: inputPath,
        artifactValidated: true,
        storage: {
          kind: "local_wrangler_r2_sqlite_cas",
          sqlitePath: r2SqlitePath,
          blobDir: R2_BLOB_DIR,
        },
        accountKeyResolution: {
          accountKey: result.plan.accountKey,
          accountKeySource: result.plan.accountKeySource,
          matchedBindingId: accountResolution.matchedBindingId,
          activeOrganizationBindingsCount:
            accountResolution.activeOrganizationBindings.length,
          note: accountResolution.d1ResolutionNote,
        },
        ...result,
        verificationReadback: {
          reconciliationGate: gateReadback,
          durableCreditLedger: ledgerReadback,
        },
        liveApiRequestsIssued: 0,
      },
      null,
      2,
    ),
  );
  if (!result.applied) process.exit(1);
}

await main();
