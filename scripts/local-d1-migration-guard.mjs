#!/usr/bin/env node
/**
 * Executable CLI entry point for the fail-safe local D1 migration guard.
 *
 * The reusable guard logic lives in `./local-d1-migration-guard-core.mjs` (no
 * shebang) so tests can import it. This file keeps the shebang, re-exports the
 * same functions for backward-compatible imports, and executes the CLI only
 * when invoked directly.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkDrizzleJournalConsistency,
  findLocalD1Database,
  inspectLocalD1Migrations,
  runMigrationGuard,
} from "./local-d1-migration-guard-core.mjs";

export {
  checkDrizzleJournalConsistency,
  findLocalD1Database,
  inspectLocalD1Migrations,
  runMigrationGuard,
};

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has("--check");
  const allowAutoMigrate = process.env.OPENSEO_ALLOW_AUTO_MIGRATE === "true";

  const result = runMigrationGuard({
    allowAutoMigrate,
    checkOnly,
  });
  process.exit(result.exitCode);
}
