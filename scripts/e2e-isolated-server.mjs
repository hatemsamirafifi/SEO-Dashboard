#!/usr/bin/env node
/**
 * Isolated E2E dev-server runner.
 *
 * Playwright's E2E suite must run against a disposable D1 + R2 state, never the
 * active `.wrangler/state/v3` data. This runner:
 *
 * 1. Creates (or validates) a disposable persistence root.
 * 2. Applies the local Drizzle D1 migrations to that disposable D1.
 * 3. Scrubs provider credentials and forces deterministic E2E flags.
 * 4. Starts `vite dev --mode e2e` with `OPENSEO_E2E_PERSIST_DIR` set, so
 *    `@cloudflare/vite-plugin` persists only inside the disposable directory.
 * 5. Stops the child and deletes only the disposable directory on exit.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  assertIsolatedE2ePersistPath,
  createDisposableE2ePersistDir,
} from "./e2e-isolation-guard.mjs";
import { startE2eWordPressFixture } from "./e2e-wp-fixture.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const port = Number(process.env.PORT ?? 3197);

// Active provider credentials must never reach the E2E runtime. Empty strings
// override any value inherited from the shell or a loaded `.env` file.
const SCRUBBED_ENV_KEYS = [
  "SERPER_API_KEY",
  "MANGOOLS_API_KEY",
  "SERANKING_API_KEY",
  "OPENPAGERANK_API_KEY",
  "DATAFORSEO_API_LOGIN",
  "DATAFORSEO_API_PASSWORD",
  "DATAFORSEO_LOGIN",
  "DATAFORSEO_PASSWORD",
  "DATAFORSEO_API_KEY",
  "ZENSERP_API_KEY",
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "OPENROUTER_API_KEY",
  "OLLAMA_API_KEY",
  "SAM_MCP_CREDENTIALS_ENCRYPTION_KEY",
  "AI_CREDENTIALS_ENCRYPTION_KEY",
  "BETTER_AUTH_SECRET",
];

let persistDir = null;
let persistDirCreatedByRunner = false;
let child = null;
let wpFixture = null;
let cleanedUp = false;
let shuttingDown = false;

function log(message) {
  console.log(`[e2e-isolated] ${message}`);
}

function logError(message) {
  console.error(`[e2e-isolated] ${message}`);
}

function isSameOrInside(childPath, parentPath) {
  if (childPath === parentPath) return true;
  const relative = path.relative(parentPath, childPath);
  return (
    relative !== "" &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
}

function shouldDeletePersistDir() {
  if (!persistDir) return false;
  if (persistDirCreatedByRunner) return true;
  try {
    const canonicalTmp = fs.realpathSync(os.tmpdir());
    return isSameOrInside(persistDir, canonicalTmp);
  } catch {
    return false;
  }
}

async function cleanupPersistDir() {
  if (cleanedUp) return;
  cleanedUp = true;
  if (wpFixture) {
    await wpFixture.close().catch(() => {});
    wpFixture = null;
  }

  if (!persistDir) return;

  if (!shouldDeletePersistDir()) {
    log(
      `Leaving user-supplied E2E persistence directory in place: ${persistDir}`,
    );
    return;
  }

  try {
    // Re-validate immediately before deleting: the path must still be a
    // disposable root, never `.wrangler` or the repository root.
    assertIsolatedE2ePersistPath(persistDir, repoRoot);
    fs.rmSync(persistDir, { recursive: true, force: true });
    log(`Removed disposable E2E state: ${persistDir}`);
  } catch (error) {
    logError(
      `Refusing to delete E2E persistence directory ${persistDir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function stopChild(signal = "SIGTERM") {
  if (child && child.exitCode === null && !child.killed) {
    try {
      child.kill(signal);
    } catch {
      // The child may already be gone.
    }
  }
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Received ${signal}; stopping the isolated E2E server...`);
  stopChild("SIGTERM");

  // If the child does not exit promptly, force it, then clean up and exit.
  const forceTimer = setTimeout(() => {
    stopChild("SIGKILL");
    cleanupPersistDir();
    process.exit(0);
  }, 8_000);
  forceTimer.unref();
}

function buildChildEnv() {
  const env = { ...process.env };

  for (const key of SCRUBBED_ENV_KEYS) {
    env[key] = "";
  }

  env.GOOGLE_ADS_ENABLED = "false";
  env.DATAFORSEO_ENABLED = "false";
  env.AUTH_MODE = "local_noauth";
  // Ephemeral per-run encryption key for disposable E2E credential storage only.
  env.SAM_MCP_CREDENTIALS_ENCRYPTION_KEY = crypto
    .randomBytes(32)
    .toString("hex");
  env.SAM_EXTERNAL_MCP_ENABLED = "false";
  env.SAM_EXTERNAL_MCP_EGRESS_MODE = "disabled";
  env.SAM_MCP_GATEWAY_URL = "";
  env.SAM_MCP_GATEWAY_TOKEN = "";
  env.SAM_MCP_GATEWAY_CALLER = "";
  env.VITE_E2E_DOMAIN_FIXTURES = "1";
  env.VITE_E2E_KEYWORD_FIXTURES = "1";
  env.VITE_E2E_AUDIT_FIXTURES = "1";
  env.VITE_E2E_SAM_FIXTURES = "1";
  env.OPENSEO_E2E_PERSIST_DIR = persistDir;
  env.VITE_SHOW_DEVTOOLS = "false";
  env.PORT = String(port);
  env.NODE_OPTIONS = "";

  return env;
}

function preparePersistDir() {
  const requested = process.env.OPENSEO_E2E_PERSIST_DIR?.trim();

  if (requested) {
    const resolved = assertIsolatedE2ePersistPath(requested, repoRoot);
    persistDir = resolved.persistPath;
    persistDirCreatedByRunner = false;
    fs.mkdirSync(path.join(persistDir, "v3", "d1"), { recursive: true });
    fs.mkdirSync(path.join(persistDir, "v3", "r2"), { recursive: true });
    log(`Using supplied isolated E2E persistence: ${persistDir}`);
    return;
  }

  persistDir = createDisposableE2ePersistDir(os.tmpdir(), repoRoot);
  persistDirCreatedByRunner = true;
  log(`Created disposable E2E persistence: ${persistDir}`);
}

const MIGRATION_TIMEOUT_MS = 180_000;
const OUTPUT_TAIL_LIMIT_CHARS = 8_192;

function appendTail(current, chunk) {
  const combined = current + chunk;
  return combined.length > OUTPUT_TAIL_LIMIT_CHARS
    ? combined.slice(-OUTPUT_TAIL_LIMIT_CHARS)
    : combined;
}

function applyMigrations(env) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    logError(
      "Initializing disposable D1 via Wrangler and applying Drizzle SQL migrations...",
    );

    const wranglerBin = path.join(repoRoot, "node_modules", ".bin", "wrangler");
    const cmd = fs.existsSync(wranglerBin) ? wranglerBin : "pnpm";
    const baseArgs = fs.existsSync(wranglerBin) ? [] : ["exec", "wrangler"];

    const migrationChild = spawn(
      cmd,
      [
        ...baseArgs,
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        persistDir,
        "--command",
        "CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);",
      ],
      {
        cwd: repoRoot,
        env: {
          ...env,
          CI: "1",
          NO_COLOR: "1",
          WRANGLER_SEND_METRICS: "false",
          CLOUDFLARE_API_TOKEN: "",
        },
        // Non-interactive stdin; drain stdout/stderr into bounded buffers so
        // pipe backpressure never blocks Wrangler or floods Playwright.
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child = migrationChild;

    let stdoutTail = "";
    let stderrTail = "";
    let timedOut = false;

    migrationChild.stdout?.on("data", (chunk) => {
      stdoutTail = appendTail(stdoutTail, chunk.toString("utf8"));
    });
    migrationChild.stderr?.on("data", (chunk) => {
      stderrTail = appendTail(stderrTail, chunk.toString("utf8"));
    });

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      stopChild("SIGTERM");
      setTimeout(() => stopChild("SIGKILL"), 5_000).unref();
    }, MIGRATION_TIMEOUT_MS);
    timeoutHandle.unref();

    migrationChild.on("error", (error) => {
      clearTimeout(timeoutHandle);
      if (child === migrationChild) child = null;
      reject(
        new Error(
          `Failed to initialize disposable D1 via Wrangler: ${error.message}`,
        ),
      );
    });

    migrationChild.on("exit", (code, signal) => {
      clearTimeout(timeoutHandle);
      if (child === migrationChild) child = null;
      const initElapsedSec = Math.round((Date.now() - startedAt) / 1000);
      if (timedOut) {
        reject(
          new Error(
            `Disposable D1 init timed out after ${initElapsedSec}s.\nstderr tail:\n${stderrTail.trim()}\nstdout tail:\n${stdoutTail.trim()}`,
          ),
        );
        return;
      }
      if (code !== 0) {
        reject(
          new Error(
            `Disposable D1 init failed after ${initElapsedSec}s (code=${code ?? "null"}, signal=${signal ?? "none"}).\nstderr tail:\n${stderrTail.trim()}\nstdout tail:\n${stdoutTail.trim()}`,
          ),
        );
        return;
      }

      try {
        const d1Dir = path.join(
          persistDir,
          "v3",
          "d1",
          "miniflare-D1DatabaseObject",
        );
        const sqliteFile = fs
          .readdirSync(d1Dir)
          .find(
            (f) =>
              f.endsWith(".sqlite") &&
              f !== "metadata.sqlite" &&
              f !== "d1.sqlite",
          );
        if (!sqliteFile) {
          throw new Error(`No Miniflare D1 SQLite file found in ${d1Dir}`);
        }
        const db = new DatabaseSync(path.join(d1Dir, sqliteFile));
        try {
          const drizzleDir = path.join(repoRoot, "drizzle");
          const migrationFiles = fs
            .readdirSync(drizzleDir)
            .filter((f) => f.endsWith(".sql"))
            .sort();
          const insert = db.prepare(
            "INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)",
          );
          for (const file of migrationFiles) {
            const sql = fs.readFileSync(path.join(drizzleDir, file), "utf8");
            db.exec(sql);
            insert.run(file);
          }
          const totalElapsedSec = Math.round((Date.now() - startedAt) / 1000);
          logError(
            `Disposable D1 migrations applied (${migrationFiles.length} files in ${totalElapsedSec}s).`,
          );
        } finally {
          db.close();
        }
        resolve();
      } catch (err) {
        reject(
          new Error(
            `Failed applying Drizzle SQL migrations to disposable D1: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
    });
  });
}

function startServer(env) {
  log(
    `Starting vite dev on http://127.0.0.1:${port} (mode=e2e, isolated state)`,
  );

  child = spawn(
    "pnpm",
    [
      "exec",
      "vite",
      "dev",
      "--mode",
      "e2e",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: repoRoot,
      env,
      stdio: "inherit",
    },
  );

  child.on("error", (error) => {
    logError(`Failed to start the E2E server: ${error.message}`);
    cleanupPersistDir();
    process.exit(1);
  });

  child.on("exit", (code, signal) => {
    const exitCode = code ?? (signal ? 1 : 0);
    log(
      `E2E server exited (code=${code ?? "null"}, signal=${signal ?? "none"}).`,
    );
    cleanupPersistDir();
    process.exit(exitCode);
  });
}

async function main() {
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGHUP", () => shutdown("SIGHUP"));

  preparePersistDir();
  const env = buildChildEnv();
  if (process.env.OPENSEO_E2E_WP_FIXTURE === "1") {
    wpFixture = await startE2eWordPressFixture();
    Object.assign(env, wpFixture.envOverrides);
    log("Started isolated E2E WordPress Companion + pinned gateway fixture.");
  }
  await applyMigrations(env);
  if (shuttingDown) return;
  startServer(env);
}

main().catch((error) => {
  logError(error instanceof Error ? error.message : String(error));
  cleanupPersistDir();
  process.exit(1);
});
