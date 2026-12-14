/**
 * Local-only Wrangler miniflare R2 ETag-CAS adapter over `.wrangler/state/v3/r2/`.
 *
 * Mirrors the exact wire & metadata semantics of `src/server/lib/r2-cache.ts`
 * (`dataforseo-cache/` key prefix, JSON serialization, MD5 etag,
 * `custom_metadata.expiresAt`, and strict `expectedEtag` CAS checks inside SQLite
 * `BEGIN IMMEDIATE` transactions) using Node built-in `node:sqlite` + `node:fs`.
 * Never touches remote Cloudflare R2.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isProtectedSeRankingBillingPayload } from "./billing-protection-persistence";

const CACHE_PREFIX = "dataforseo-cache/";

export type LocalWranglerR2CasStorage = {
  sqlitePath: string;
  blobDir: string;
  getCachedWithEtag: (
    key: string,
  ) => Promise<{ data: unknown; etag: string | null }>;
  putCachedIfMatch: <T>(
    key: string,
    data: T,
    ttlSeconds: number,
    expectedEtag: string | null,
  ) => Promise<boolean>;
};

export function findLocalWranglerR2SqlitePath(repoRoot: string): string | null {
  const bucketDir = path.join(
    repoRoot,
    ".wrangler",
    "state",
    "v3",
    "r2",
    "miniflare-R2BucketObject",
  );
  if (!existsSync(bucketDir)) return null;
  const candidates = readdirSync(bucketDir)
    .filter((entry) => entry.endsWith(".sqlite") && entry !== "metadata.sqlite")
    .toSorted();
  for (const entry of candidates) {
    const candidate = path.join(bucketDir, entry);
    try {
      const db = new DatabaseSync(candidate, { readOnly: true });
      try {
        const hasTable = db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_mf_objects'",
          )
          .get();
        if (hasTable !== undefined) return candidate;
      } finally {
        db.close();
      }
    } catch {
      // Probe next SQLite candidate.
    }
  }
  return null;
}

function parseExpiresAt(rawMetadata: string | null): string | null {
  if (!rawMetadata) return null;
  try {
    const parsed: unknown = JSON.parse(rawMetadata) as unknown;
    if (parsed !== null && typeof parsed === "object") {
      const exp = (parsed as { expiresAt?: unknown }).expiresAt;
      return typeof exp === "string" ? exp : null;
    }
  } catch {
    return null;
  }
  return null;
}

function newBlobId(): string {
  return `${randomBytes(32).toString("hex")}${Date.now().toString(16).padStart(16, "0")}`;
}

export function createLocalWranglerR2CasStorage(input: {
  sqlitePath: string;
  blobDir: string;
}): LocalWranglerR2CasStorage {
  const { sqlitePath, blobDir } = input;
  if (!existsSync(sqlitePath)) {
    throw new Error(`Local R2 SQLite database not found: ${sqlitePath}`);
  }
  if (!existsSync(blobDir)) {
    mkdirSync(blobDir, { recursive: true });
  }

  return {
    sqlitePath,
    blobDir,
    async getCachedWithEtag(
      key: string,
    ): Promise<{ data: unknown; etag: string | null }> {
      const fullKey = `${CACHE_PREFIX}${key}`;
      const db = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const row = db
          .prepare(
            "SELECT blob_id, etag, custom_metadata FROM _mf_objects WHERE key = ?",
          )
          .get(fullKey) as
          | { blob_id?: unknown; etag?: unknown; custom_metadata?: unknown }
          | undefined;
        if (
          !row ||
          typeof row.etag !== "string" ||
          typeof row.blob_id !== "string"
        ) {
          return { data: null, etag: null };
        }
        const expiresAt = parseExpiresAt(
          typeof row.custom_metadata === "string" ? row.custom_metadata : null,
        );
        const expired = Boolean(
          expiresAt && Date.parse(expiresAt) < Date.now(),
        );
        const blobPath = path.join(blobDir, row.blob_id);
        if (!existsSync(blobPath)) {
          return { data: null, etag: row.etag };
        }
        try {
          const parsed: unknown = JSON.parse(
            readFileSync(blobPath, "utf8"),
          ) as unknown;
          if (expired && !isProtectedSeRankingBillingPayload(key, parsed)) {
            return { data: null, etag: row.etag };
          }
          return { data: parsed, etag: row.etag };
        } catch {
          return { data: null, etag: row.etag };
        }
      } finally {
        db.close();
      }
    },
    async putCachedIfMatch<T>(
      key: string,
      data: T,
      ttlSeconds: number,
      expectedEtag: string | null,
    ): Promise<boolean> {
      const fullKey = `${CACHE_PREFIX}${key}`;
      const json = JSON.stringify(data);
      const size = Buffer.byteLength(json, "utf8");
      const etag = createHash("md5").update(json, "utf8").digest("hex");
      const version = randomBytes(16).toString("hex");
      const blobId = newBlobId();
      const blobPath = path.join(blobDir, blobId);
      const uploaded = Date.now();
      const customMetadata =
        Number.isFinite(ttlSeconds) && ttlSeconds > 0
          ? JSON.stringify({
              expiresAt: new Date(uploaded + ttlSeconds * 1000).toISOString(),
            })
          : "{}";

      writeFileSync(blobPath, json, "utf8");
      const db = new DatabaseSync(sqlitePath);
      let oldBlobIdToRemove: string | null = null;
      let committed = false;
      try {
        db.exec("BEGIN IMMEDIATE");
        const existing = db
          .prepare("SELECT blob_id, etag FROM _mf_objects WHERE key = ?")
          .get(fullKey) as { blob_id?: unknown; etag?: unknown } | undefined;
        const matches =
          expectedEtag === null
            ? existing === undefined
            : existing !== undefined && existing.etag === expectedEtag;
        if (!matches) {
          db.exec("ROLLBACK");
          return false;
        }
        if (typeof existing?.blob_id === "string") {
          oldBlobIdToRemove = existing.blob_id;
        }
        db.prepare(
          `INSERT INTO _mf_objects
           (key, blob_id, version, size, etag, uploaded, checksums, http_metadata, custom_metadata)
           VALUES (?, ?, ?, ?, ?, ?, '{}', '{"contentType":"application/json"}', ?)
           ON CONFLICT(key) DO UPDATE SET
             blob_id = excluded.blob_id,
             version = excluded.version,
             size = excluded.size,
             etag = excluded.etag,
             uploaded = excluded.uploaded,
             http_metadata = excluded.http_metadata,
             custom_metadata = excluded.custom_metadata`,
        ).run(fullKey, blobId, version, size, etag, uploaded, customMetadata);
        db.exec("COMMIT");
        committed = true;
        return true;
      } finally {
        db.close();
        if (!committed && existsSync(blobPath)) {
          try {
            unlinkSync(blobPath);
          } catch {
            // ignore cleanup failure
          }
        } else if (
          committed &&
          oldBlobIdToRemove &&
          oldBlobIdToRemove !== blobId
        ) {
          const oldPath = path.join(blobDir, oldBlobIdToRemove);
          if (existsSync(oldPath)) {
            try {
              unlinkSync(oldPath);
            } catch {
              // ignore cleanup failure
            }
          }
        }
      }
    },
  };
}
