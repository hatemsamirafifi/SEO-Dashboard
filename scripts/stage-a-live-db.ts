/**
 * Stage A Native SERP KD local D1 + Serper credential helpers (`candidate_a_only`).
 *
 * Reads `.dev.vars`, decrypts the stored Serper credentials via
 * `symmetricDecrypt`, locates the local D1 SQLite database, and reads Serper
 * quota/headroom state. Read-only by default; the API key is never logged.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { symmetricDecrypt } from "better-auth/crypto";
import { z } from "zod";
import {
  STAGE_A_MIN_HEADROOM,
  STAGE_A_ORGANIZATION_ID,
  STAGE_A_PROJECT_ID,
  STAGE_A_SERPER_DAILY_LIMIT,
  STAGE_A_SERPER_MONTHLY_LIMIT,
  tryParseJson,
  type CredentialLoadResult,
  type SerperQuotaSnapshot,
} from "./stage-a-live-report-helpers";

export function readDevVars(repoRoot: string): Record<string, string> {
  const file = path.join(repoRoot, ".dev.vars");
  if (!existsSync(file)) return {};
  const values: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    values[trimmed.slice(0, eq).trim()] = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/gu, "");
  }
  return values;
}

export function resolveSerperEncryptionKey(
  devVars: Readonly<Record<string, string>>,
): string | null {
  const base =
    devVars.AI_CREDENTIALS_ENCRYPTION_KEY ||
    devVars.BETTER_AUTH_SECRET ||
    process.env.AI_CREDENTIALS_ENCRYPTION_KEY ||
    process.env.BETTER_AUTH_SECRET;
  return base ? `${base}:serp-serper-credentials-v1` : null;
}

export function computeSerperAccountHash(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 32);
}

export function findStageADatabasePath(repoRoot: string): string {
  const dir = path.join(
    repoRoot,
    ".wrangler",
    "state",
    "v3",
    "d1",
    "miniflare-D1DatabaseObject",
  );
  if (!existsSync(dir))
    throw new Error(`Local D1 state directory not found: ${dir}`);
  const candidates = readdirSync(dir)
    .filter((entry) => entry.endsWith(".sqlite") && entry !== "metadata.sqlite")
    .sort();
  for (const entry of candidates) {
    const candidate = path.join(dir, entry);
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(candidate, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 5000;");
      const row = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'serper_usage_events' LIMIT 1",
        )
        .get();
      if (row) return candidate;
    } catch {
      // Not the Stage A database (or unreadable); keep searching.
    } finally {
      db?.close();
    }
  }
  throw new Error(
    `No local D1 SQLite database containing serper_usage_events found under ${dir}`,
  );
}

export function openStageADatabase(
  dbPath: string,
  readOnly: boolean,
): DatabaseSync {
  const db = readOnly
    ? new DatabaseSync(dbPath, { readOnly: true })
    : new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

const storedPayloadSchema = z.object({
  apiKey: z.string().min(1),
  creditSettings: z
    .object({
      dailyLimit: z.number().optional(),
      monthlyLimit: z.number().optional(),
    })
    .optional(),
});
const providerRowSchema = z.object({
  organization_id: z.string().nullable(),
  project_id: z.string().nullable(),
  credentials: z.string().nullable(),
});

function parseStoredSerperPayload(decrypted: string): {
  apiKey: string;
  dailyLimit?: number;
  monthlyLimit?: number;
} | null {
  const outer = storedPayloadSchema.safeParse(tryParseJson(decrypted));
  if (outer.success) {
    const inner = storedPayloadSchema.safeParse(
      tryParseJson(outer.data.apiKey),
    );
    const creditSettings =
      outer.data.creditSettings ??
      (inner.success ? inner.data.creditSettings : undefined);
    return {
      apiKey: inner.success ? inner.data.apiKey : outer.data.apiKey,
      dailyLimit: creditSettings?.dailyLimit,
      monthlyLimit: creditSettings?.monthlyLimit,
    };
  }
  const trimmed = decrypted.trim();
  return trimmed.length > 0 ? { apiKey: trimmed } : null;
}

export async function loadSerperCredentials(
  db: DatabaseSync,
  devVars: Readonly<Record<string, string>>,
): Promise<CredentialLoadResult> {
  const key = resolveSerperEncryptionKey(devVars);
  if (!key) return { ok: false, reason: "missing_encryption_key" };
  const row = db
    .prepare(
      `SELECT organization_id, project_id, credentials
         FROM seo_provider_settings
        WHERE provider = 'serper' AND (project_id = ? OR organization_id = ?)
        ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END
        LIMIT 1`,
    )
    .get(STAGE_A_PROJECT_ID, STAGE_A_ORGANIZATION_ID, STAGE_A_PROJECT_ID);
  const parsed = providerRowSchema.safeParse(row);
  if (!parsed.success || !parsed.data.credentials) {
    return { ok: false, reason: "serper_credentials_row_missing" };
  }
  let plaintext: string;
  try {
    plaintext = await symmetricDecrypt({
      key,
      data: parsed.data.credentials,
    });
  } catch {
    return { ok: false, reason: "serper_credentials_decrypt_failed" };
  }
  const payload = parseStoredSerperPayload(plaintext);
  if (!payload)
    return { ok: false, reason: "serper_credentials_payload_invalid" };
  return {
    ok: true,
    credentials: {
      apiKey: payload.apiKey,
      dailyLimit: payload.dailyLimit ?? STAGE_A_SERPER_DAILY_LIMIT,
      monthlyLimit: payload.monthlyLimit ?? STAGE_A_SERPER_MONTHLY_LIMIT,
      projectId: parsed.data.project_id ?? STAGE_A_PROJECT_ID,
      organizationId: parsed.data.organization_id ?? STAGE_A_ORGANIZATION_ID,
    },
  };
}

const usageTotalsSchema = z.object({
  events: z.coerce.number(),
  units: z.coerce.number(),
});
const reservationTotalsSchema = z.object({
  reserved: z.coerce.number(),
  uncertain: z.coerce.number(),
});

export function readSerperQuota(
  db: DatabaseSync,
  scope: { accountHash: string | null; organizationId: string },
  limits: { dailyLimit: number; monthlyLimit: number },
  now = new Date(),
): SerperQuotaSnapshot {
  const dayKey = now.toISOString().slice(0, 10);
  const monthKey = now.toISOString().slice(0, 7);
  const scopeColumn = scope.accountHash ? "account_hash" : "organization_id";
  const scopeValue = scope.accountHash ?? scope.organizationId;
  const daily = usageTotalsSchema.parse(
    db
      .prepare(
        `SELECT COUNT(*) AS events, COALESCE(SUM(units_consumed), 0) AS units
           FROM serper_usage_events WHERE day_key = ? AND ${scopeColumn} = ?`,
      )
      .get(dayKey, scopeValue) ?? { events: 0, units: 0 },
  );
  const monthly = usageTotalsSchema.parse(
    db
      .prepare(
        `SELECT COUNT(*) AS events, COALESCE(SUM(units_consumed), 0) AS units
           FROM serper_usage_events WHERE month_key = ? AND ${scopeColumn} = ?`,
      )
      .get(monthKey, scopeValue) ?? { events: 0, units: 0 },
  );
  const active = reservationTotalsSchema.parse(
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END), 0) AS reserved,
                COALESCE(SUM(CASE WHEN status = 'uncertain' THEN 1 ELSE 0 END), 0) AS uncertain
           FROM serper_quota_reservations
          WHERE status IN ('reserved', 'uncertain') AND ${scopeColumn} = ?`,
      )
      .get(scopeValue) ?? { reserved: 0, uncertain: 0 },
  );
  const dailyRemaining = limits.dailyLimit - daily.units;
  const monthlyRemaining = limits.monthlyLimit - monthly.units;
  const blockers: string[] = [];
  if (active.reserved + active.uncertain > 0) {
    blockers.push(
      `active_serper_reservations=${active.reserved + active.uncertain}`,
    );
  }
  if (dailyRemaining < STAGE_A_MIN_HEADROOM)
    blockers.push(`daily_headroom=${dailyRemaining}`);
  if (monthlyRemaining < STAGE_A_MIN_HEADROOM)
    blockers.push(`monthly_headroom=${monthlyRemaining}`);
  return {
    dayKey,
    monthKey,
    dailySpentUnits: daily.units,
    dailyEventCount: daily.events,
    monthlySpentUnits: monthly.units,
    monthlyEventCount: monthly.events,
    activeReservedCount: active.reserved,
    activeUncertainCount: active.uncertain,
    dailyLimit: limits.dailyLimit,
    monthlyLimit: limits.monthlyLimit,
    dailyRemaining,
    monthlyRemaining,
    headroomOk: blockers.length === 0,
    blockers,
  };
}
