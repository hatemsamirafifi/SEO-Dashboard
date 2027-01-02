#!/usr/bin/env node
/**
 * Deterministic, reproducible packager for the OpenSEO WordPress Companion plugin.
 *
 * Produces:
 *   dist/wordpress/openseo-wordpress-companion-<version>.zip
 *   dist/wordpress/openseo-wordpress-companion-<version>.zip.sha256
 *
 * Uses Python's stdlib zipfile with sorted entries, fixed UTC timestamp
 * (2027-01-01T00:00:00Z), and normalized POSIX permissions (0644) so two
 * consecutive builds produce byte-identical artifacts and matching SHA-256 hashes.
 * Strictly excludes tests/, dotfiles, logs, credentials, and dev artifacts.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const pluginSlug = "openseo-wordpress-companion";
const pluginDir = path.join(repoRoot, "wordpress", pluginSlug);
const mainFile = path.join(pluginDir, `${pluginSlug}.php`);
const versionMatch = fs
  .readFileSync(mainFile, "utf8")
  .match(
    /^\s*\*\s*Version:\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?)\s*$/m,
  );
if (!versionMatch) {
  throw new Error(`Could not determine plugin Version from ${mainFile}`);
}
const version = versionMatch[1];
const outDir = path.join(repoRoot, "dist", "wordpress");
const zipName = `${pluginSlug}-${version}.zip`;
const zipPath = path.join(outDir, zipName);
const shaPath = `${zipPath}.sha256`;

fs.mkdirSync(outDir, { recursive: true });

const pyScript = `
import os, sys, zipfile

plugin_dir = sys.argv[1]
plugin_slug = sys.argv[2]
zip_path = sys.argv[3]

EXCLUDED_DIRS = {"tests", ".git", ".github", "node_modules", "vendor-dev"}
EXCLUDED_EXTS = {".log", ".tmp", ".bak", ".swp", ".env"}

files = []
for root, dirs, filenames in os.walk(plugin_dir):
    dirs[:] = sorted(d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith("."))
    for name in sorted(filenames):
        if name.startswith(".") or name.lower() in {"runtime-credentials.json", "secrets.json"}:
            continue
        if any(name.lower().endswith(ext) for ext in EXCLUDED_EXTS):
            continue
        full = os.path.join(root, name)
        rel = os.path.relpath(full, plugin_dir).replace(os.sep, "/")
        files.append((full, f"{plugin_slug}/{rel}"))

files.sort(key=lambda pair: pair[1])
FIXED_TIME = (2027, 1, 1, 0, 0, 0)

with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for full, arcname in files:
        zi = zipfile.ZipInfo(filename=arcname, date_time=FIXED_TIME)
        zi.compress_type = zipfile.ZIP_DEFLATED
        zi.create_system = 3
        zi.external_attr = (0o100644 << 16)
        with open(full, "rb") as fh:
            zf.writestr(zi, fh.read())

print(f"PACKAGED={len(files)}")
`;

const output = execFileSync(
  "python3",
  ["-c", pyScript, pluginDir, pluginSlug, zipPath],
  { encoding: "utf8" },
).trim();

const digest = crypto
  .createHash("sha256")
  .update(fs.readFileSync(zipPath))
  .digest("hex");
fs.writeFileSync(shaPath, `${digest}  ${zipName}\n`, "utf8");

console.log(
  `${output}\nZIP=${zipPath}\nSHA256=${digest}\nCHECKSUM_FILE=${shaPath}`,
);
