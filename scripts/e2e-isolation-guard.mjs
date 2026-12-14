/**
 * E2E persistence isolation guard.
 *
 * Playwright E2E must never read or mutate the active local Cloudflare state
 * (`.wrangler/state/v3`), which holds the user's real D1 database and R2 cache.
 * This module resolves canonical paths and fails closed when a requested
 * persistence root overlaps that active state.
 *
 * No shebang: this module is imported by `vite.config.ts`, the isolated E2E
 * server runner, and Vitest.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Resolve `input` to an absolute path and, when it (or an ancestor) exists,
 * follow symlinks so overlap checks cannot be bypassed with a link.
 */
export function canonicalizePath(input) {
  if (typeof input !== "string" || input.trim() === "") {
    throw new Error("A non-empty path is required.");
  }

  const resolved = path.resolve(input);
  let existing = resolved;
  const missingSegments = [];

  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missingSegments.unshift(path.basename(existing));
    existing = parent;
  }

  let canonicalBase = existing;
  try {
    canonicalBase = fs.realpathSync(existing);
  } catch {
    canonicalBase = existing;
  }

  return missingSegments.length > 0
    ? path.join(canonicalBase, ...missingSegments)
    : canonicalBase;
}

function isSameOrInside(child, parent) {
  if (child === parent) return true;
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
}

function pathsOverlap(a, b) {
  return isSameOrInside(a, b) || isSameOrInside(b, a);
}

/**
 * Validate that `persistPath` is a disposable E2E persistence root that cannot
 * overlap the repository's active `.wrangler/state/v3` D1/R2 data.
 *
 * Returns the canonical paths on success and throws on any unsafe input
 * (empty path, repository root, anything under `.wrangler`, or a D1/R2
 * subdirectory that overlaps active state).
 */
export function assertIsolatedE2ePersistPath(persistPath, repoRoot) {
  if (typeof persistPath !== "string" || persistPath.trim() === "") {
    throw new Error(
      "[e2e-isolation] OPENSEO_E2E_PERSIST_DIR is required and must be a non-empty path.",
    );
  }
  if (typeof repoRoot !== "string" || repoRoot.trim() === "") {
    throw new Error("[e2e-isolation] A non-empty repository root is required.");
  }

  const canonicalRepoRoot = canonicalizePath(repoRoot);
  const canonicalPersistPath = canonicalizePath(persistPath);
  const canonicalWranglerDir = canonicalizePath(
    path.join(canonicalRepoRoot, ".wrangler"),
  );
  const canonicalActiveStateDir = canonicalizePath(
    path.join(canonicalRepoRoot, ".wrangler", "state", "v3"),
  );

  if (canonicalPersistPath === canonicalRepoRoot) {
    throw new Error(
      `[e2e-isolation] Refusing to use the repository root as E2E persistence: ${canonicalPersistPath}`,
    );
  }

  if (isSameOrInside(canonicalPersistPath, canonicalWranglerDir)) {
    throw new Error(
      `[e2e-isolation] Refusing to use active Wrangler state for E2E persistence: ${canonicalPersistPath} overlaps ${canonicalWranglerDir}`,
    );
  }

  for (const subdir of ["d1", "r2"]) {
    const candidate = canonicalizePath(
      path.join(canonicalPersistPath, "v3", subdir),
    );
    if (
      pathsOverlap(candidate, canonicalActiveStateDir) ||
      isSameOrInside(candidate, canonicalWranglerDir)
    ) {
      throw new Error(
        `[e2e-isolation] Refusing E2E ${subdir} persistence at ${candidate}: it overlaps active state ${canonicalActiveStateDir}`,
      );
    }
  }

  return {
    persistPath: canonicalPersistPath,
    repoRoot: canonicalRepoRoot,
    wranglerDir: canonicalWranglerDir,
    activeStateDir: canonicalActiveStateDir,
    d1Dir: canonicalizePath(path.join(canonicalPersistPath, "v3", "d1")),
    r2Dir: canonicalizePath(path.join(canonicalPersistPath, "v3", "r2")),
  };
}

/**
 * Create a fresh disposable persistence root and its `v3/d1` + `v3/r2`
 * subdirectories. When `repoRoot` is provided the new path is validated before
 * it is returned.
 */
export function createDisposableE2ePersistDir(baseDir = os.tmpdir(), repoRoot) {
  if (typeof baseDir !== "string" || baseDir.trim() === "") {
    throw new Error("[e2e-isolation] A non-empty base directory is required.");
  }

  const resolvedBase = path.resolve(baseDir);
  fs.mkdirSync(resolvedBase, { recursive: true });
  const persistDir = fs.mkdtempSync(
    path.join(resolvedBase, "openseo-e2e-persist-"),
  );

  fs.mkdirSync(path.join(persistDir, "v3", "d1"), { recursive: true });
  fs.mkdirSync(path.join(persistDir, "v3", "r2"), { recursive: true });

  if (repoRoot) {
    assertIsolatedE2ePersistPath(persistDir, repoRoot);
  }

  return persistDir;
}
