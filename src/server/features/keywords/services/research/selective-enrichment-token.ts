import { z } from "zod";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import type { SelectiveEnrichmentProvider } from "./selective-enrichment-cache";
import { loadR2Cas } from "./selective-enrichment-ledger";

/**
 * Durable, single-use confirmation tokens for selective metric enrichment.
 * The authoritative binding lives in ETag CAS on R2 whenever available; a
 * process-local map is consulted only in isolated unit tests. Consumption is
 * fail-closed on replay, expiry, CAS conflicts, binding mismatches and live
 * costs exceeding the authorized maximum.
 */

export const TOKEN_TTL_SECONDS = 600;
export const TOKEN_TTL_MS = 10 * 60 * 1000;

export type SelectiveEnrichmentField =
  | "searchVolume"
  | "cpc"
  | "keywordDifficulty";

export type SelectiveConfirmationBindings = {
  organizationId: string;
  projectId: string;
  accountHash: string;
  provider: SelectiveEnrichmentProvider;
  locationCode: number;
  languageCode: string;
  device: string;
  fields: SelectiveEnrichmentField[];
  keywords: string[];
  maxAuthorizedCost: number;
  /**
   * Mangools-only billing pool the user confirmed (welcome vs daily). Bound
   * on the stored token so a welcome-pool authorization can never silently
   * fall back to the daily pool (or vice versa) at execution time. `null`
   * for non-Mangools providers.
   */
  chargeSource?: "welcome" | "daily" | null;
};

type StoredTokenRecord = SelectiveConfirmationBindings & {
  token: string;
  budgetPool: string;
  estimatedCost: number;
  requestHash: string;
  expiresAtMs: number;
  consumed: boolean;
  chargeSource: "welcome" | "daily" | null;
};

const storedTokenRecordSchema = z.object({
  token: z.string(),
  organizationId: z.string(),
  projectId: z.string(),
  accountHash: z.string(),
  provider: z.enum([
    "mangools_kd",
    "seranking_export",
    "google_ads_keyword_planner",
  ]),
  locationCode: z.number(),
  languageCode: z.string(),
  device: z.string(),
  fields: z.array(z.enum(["searchVolume", "cpc", "keywordDifficulty"])),
  keywords: z.array(z.string()),
  maxAuthorizedCost: z.number(),
  budgetPool: z.string(),
  estimatedCost: z.number(),
  requestHash: z.string(),
  expiresAtMs: z.number(),
  consumed: z.boolean(),
  chargeSource: z.enum(["welcome", "daily"]).nullish(),
});

/** In-memory fallback only; R2 CAS is authoritative whenever available. */
const tokenStore = new Map<string, StoredTokenRecord>();

export function canonicalEnrichKey(keyword: string): string {
  return normalizeSerperQuery(keyword).toLowerCase();
}

function tokenCacheKey(token: string): string {
  return `selective:confirm:${token}`;
}

export function resetSelectiveTokenState(): void {
  tokenStore.clear();
}

/**
 * Deterministic fingerprint binding a confirmation token to tenant/project,
 * provider account, market, device, sorted fields/keywords, and max cost.
 */
export function buildSelectiveRequestHash(
  input: SelectiveConfirmationBindings,
): string {
  const sortedFields = [...new Set(input.fields)].toSorted().join(",");
  const sortedKeywords = [...new Set(input.keywords.map(canonicalEnrichKey))]
    .filter(Boolean)
    .toSorted()
    .join("|");
  return [
    input.organizationId,
    input.projectId,
    input.accountHash,
    input.provider,
    input.locationCode,
    input.languageCode.trim().toLowerCase(),
    input.device.trim().toLowerCase(),
    sortedFields,
    sortedKeywords,
    input.maxAuthorizedCost,
  ].join(":");
}

export async function issueSelectiveConfirmationToken(
  input: SelectiveConfirmationBindings & {
    budgetPool: string;
    estimatedCost: number;
    ttlMs?: number;
  },
): Promise<string> {
  const token = `sel_${crypto.randomUUID()}`;
  const maxAuthorizedCost = Math.max(0, input.maxAuthorizedCost);
  const chargeSource =
    input.provider === "mangools_kd" &&
    (input.chargeSource === "welcome" || input.chargeSource === "daily")
      ? input.chargeSource
      : null;
  const record: StoredTokenRecord = {
    token,
    organizationId: input.organizationId,
    projectId: input.projectId,
    accountHash: input.accountHash,
    provider: input.provider,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device: input.device,
    fields: [...input.fields],
    keywords: [...input.keywords],
    maxAuthorizedCost,
    budgetPool: input.budgetPool,
    estimatedCost: Math.max(0, input.estimatedCost),
    requestHash: buildSelectiveRequestHash({ ...input, maxAuthorizedCost }),
    expiresAtMs: Date.now() + (input.ttlMs ?? TOKEN_TTL_MS),
    consumed: false,
    chargeSource,
  };

  const cas = await loadR2Cas();
  if (cas) {
    const written = await cas.putCachedIfMatch(
      tokenCacheKey(token),
      record,
      TOKEN_TTL_SECONDS,
      null,
    );
    if (!written) {
      throw new Error(
        "Could not persist the selective enrichment confirmation token; retry preview.",
      );
    }
    return token;
  }

  tokenStore.set(token, record);
  try {
    const { setCached } = await import("@/server/lib/r2-cache");
    await setCached(tokenCacheKey(token), record, TOKEN_TTL_SECONDS);
  } catch {
    // R2 optional in isolated unit tests
  }
  return token;
}

/**
 * Read the stored confirmation token. Fails closed when the authoritative R2
 * CAS binding is available (transport errors propagate; a per-worker
 * `tokenStore` fallback would break distributed single-use guarantees). The
 * memory map is consulted only when R2 CAS is absent (isolated unit tests).
 */
async function readStoredTokenRecord(
  token: string,
): Promise<{ record: StoredTokenRecord; etag: string | null } | null> {
  const cas = await loadR2Cas();
  if (cas) {
    const cached = await cas.getCachedWithEtag(tokenCacheKey(token));
    if (cached.data !== null) {
      const parsed = storedTokenRecordSchema.safeParse(cached.data);
      if (parsed.success) {
        return {
          record: {
            ...parsed.data,
            chargeSource: parsed.data.chargeSource ?? null,
          },
          etag: cached.etag,
        };
      }
      return null;
    }
    return null;
  }
  const memory = tokenStore.get(token);
  return memory ? { record: memory, etag: null } : null;
}

async function persistConsumedToken(
  token: string,
  record: StoredTokenRecord,
  etag: string | null,
): Promise<void> {
  const consumedRecord: StoredTokenRecord = { ...record, consumed: true };
  const cas = await loadR2Cas();
  if (cas) {
    // Fails closed: an R2 conflict (another worker consumed the token first)
    // or a transport error propagates — never overwrite without the ETag CAS
    // and never mirror consume state into the process-local map.
    const written = await cas.putCachedIfMatch(
      tokenCacheKey(token),
      consumedRecord,
      TOKEN_TTL_SECONDS,
      etag,
    );
    if (!written) {
      throw new Error(
        "Selective enrichment confirmation token was consumed concurrently by another request; refusing to spend credits.",
      );
    }
    return;
  }
  tokenStore.set(token, consumedRecord);
  try {
    const { setCached } = await import("@/server/lib/r2-cache");
    await setCached(tokenCacheKey(token), consumedRecord, TOKEN_TTL_SECONDS);
  } catch {
    // ignore
  }
}

/**
 * Atomically consume a confirmation token after validating all bindings.
 * Fails closed on replay, expiry, CAS conflict, binding mismatch, or live
 * cost exceeding maxAuthorizedCost.
 */
export async function verifyAndConsumeSelectiveConfirmationToken(input: {
  token?: string | null;
  organizationId: string;
  projectId: string;
  accountHash: string;
  provider: SelectiveEnrichmentProvider;
  locationCode: number;
  languageCode: string;
  device?: string;
  fields: SelectiveEnrichmentField[];
  keywords: string[];
  liveCost: number;
  /**
   * Live Mangools billing pool re-assessed immediately before charging
   * (welcome vs daily); required for mangools_kd tokens.
   */
  expectedChargeSource?: "welcome" | "daily" | null;
}): Promise<{
  provider: SelectiveEnrichmentProvider;
  budgetPool: string;
  estimatedCost: number;
  maxAuthorizedCost: number;
}> {
  const rawToken = input.token?.trim();
  if (!rawToken) {
    throw new Error(
      "Missing selective enrichment confirmation token. Run preview and confirm explicitly before consuming credits.",
    );
  }

  const found = await readStoredTokenRecord(rawToken);
  if (!found) {
    throw new Error(
      "Invalid or expired selective enrichment confirmation token.",
    );
  }
  const { record, etag } = found;

  if (record.consumed) {
    throw new Error(
      "Selective enrichment confirmation token has already been used.",
    );
  }
  if (record.expiresAtMs < Date.now()) {
    try {
      await persistConsumedToken(rawToken, record, etag);
    } catch {
      // expiry itself already blocks execution
    }
    throw new Error("Selective enrichment confirmation token has expired.");
  }

  const device = (input.device ?? "desktop").trim().toLowerCase();
  const expectedHash = buildSelectiveRequestHash({
    organizationId: input.organizationId,
    projectId: input.projectId,
    accountHash: input.accountHash,
    provider: input.provider,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device,
    fields: input.fields,
    keywords: input.keywords,
    maxAuthorizedCost: record.maxAuthorizedCost,
  });

  if (
    record.organizationId !== input.organizationId ||
    record.projectId !== input.projectId ||
    record.accountHash !== input.accountHash ||
    record.provider !== input.provider ||
    record.locationCode !== input.locationCode ||
    record.languageCode.trim().toLowerCase() !==
      input.languageCode.trim().toLowerCase() ||
    record.device.trim().toLowerCase() !== device ||
    record.requestHash !== expectedHash
  ) {
    throw new Error(
      "Selective enrichment confirmation token does not match the requested project, provider, account, market, device, or keyword selection.",
    );
  }

  if (input.liveCost > record.maxAuthorizedCost) {
    throw new Error(
      `Selective enrichment live execution cost (${input.liveCost} unit(s)) exceeds the authorized maximum (${record.maxAuthorizedCost} unit(s)); re-run preview to confirm the higher cost.`,
    );
  }

  if (input.provider === "mangools_kd") {
    if (record.chargeSource !== "welcome" && record.chargeSource !== "daily") {
      throw new Error(
        "Selective enrichment confirmation token does not bind a Mangools billing pool (welcome/daily); re-run preview to issue a fresh confirmation.",
      );
    }
    if (
      (input.expectedChargeSource !== "welcome" &&
        input.expectedChargeSource !== "daily") ||
      record.chargeSource !== input.expectedChargeSource
    ) {
      throw new Error(
        `Selective enrichment authorization no longer matches the live Mangools billing pool: confirmed ${record.chargeSource}, live ${input.expectedChargeSource ?? "unverified"}. No credits were consumed; re-run preview to confirm the current pool.`,
      );
    }
  }

  await persistConsumedToken(rawToken, record, etag);

  return {
    provider: record.provider,
    budgetPool: record.budgetPool,
    estimatedCost: record.estimatedCost,
    maxAuthorizedCost: record.maxAuthorizedCost,
  };
}
