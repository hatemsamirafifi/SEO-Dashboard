import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertIsolatedE2ePersistPath,
  createDisposableE2ePersistDir,
} from "../../scripts/e2e-isolation-guard.mjs";

const repoRoot = process.cwd();
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("E2E persistence isolation guard", () => {
  it("rejects an empty persistence path", () => {
    expect(() => assertIsolatedE2ePersistPath("", repoRoot)).toThrow(
      /non-empty path/i,
    );
    expect(() => assertIsolatedE2ePersistPath("   ", repoRoot)).toThrow(
      /non-empty path/i,
    );
  });

  it("rejects the repository root itself", () => {
    expect(() => assertIsolatedE2ePersistPath(repoRoot, repoRoot)).toThrow(
      /repository root/i,
    );
  });

  it("rejects the active .wrangler directory and its descendants", () => {
    for (const candidate of [
      path.join(repoRoot, ".wrangler"),
      path.join(repoRoot, ".wrangler", "state"),
      path.join(repoRoot, ".wrangler", "state", "v3"),
      path.join(repoRoot, ".wrangler", "state", "v3", "d1"),
      path.join(repoRoot, ".wrangler", "state", "v3", "r2"),
    ]) {
      expect(
        () => assertIsolatedE2ePersistPath(candidate, repoRoot),
        `expected rejection for ${candidate}`,
      ).toThrow(/overlaps/i);
    }
  });

  it("rejects relative traversal that resolves into .wrangler", () => {
    const traversal = path.join(
      "scripts",
      "..",
      ".wrangler",
      "state",
      "v3",
      "d1",
    );
    expect(() => assertIsolatedE2ePersistPath(traversal, repoRoot)).toThrow(
      /overlaps/i,
    );
  });

  it("rejects a symlink that points into the active state", () => {
    const linkBase = fs.mkdtempSync(
      path.join(os.tmpdir(), "openseo-e2e-link-"),
    );
    tempDirs.push(linkBase);
    const fixtureRepo = path.join(linkBase, "repo");
    const activeState = path.join(fixtureRepo, ".wrangler", "state", "v3");
    fs.mkdirSync(activeState, { recursive: true });
    const linkPath = path.join(linkBase, "linked-state");
    try {
      fs.symlinkSync(activeState, linkPath, "dir");
    } catch {
      // Symlinks may be unavailable (e.g. restricted Windows); the other
      // rejection cases still cover the guard.
      return;
    }

    expect(() => assertIsolatedE2ePersistPath(linkPath, fixtureRepo)).toThrow(
      /overlaps/i,
    );
  });

  it("allows a disposable temp directory and returns canonical paths", () => {
    const persistDir = createDisposableE2ePersistDir(os.tmpdir(), repoRoot);
    tempDirs.push(persistDir);

    expect(fs.statSync(path.join(persistDir, "v3", "d1")).isDirectory()).toBe(
      true,
    );
    expect(fs.statSync(path.join(persistDir, "v3", "r2")).isDirectory()).toBe(
      true,
    );

    const resolved = assertIsolatedE2ePersistPath(persistDir, repoRoot);
    expect(resolved.persistPath).toBe(fs.realpathSync(persistDir));
    expect(resolved.d1Dir).toBe(
      path.join(fs.realpathSync(persistDir), "v3", "d1"),
    );
    expect(resolved.r2Dir).toBe(
      path.join(fs.realpathSync(persistDir), "v3", "r2"),
    );
  });

  it("allows a not-yet-created path outside .wrangler", () => {
    const candidate = path.join(
      os.tmpdir(),
      `openseo-e2e-allowed-${process.pid}-${Date.now()}`,
    );
    expect(() =>
      assertIsolatedE2ePersistPath(candidate, repoRoot),
    ).not.toThrow();
  });
});
