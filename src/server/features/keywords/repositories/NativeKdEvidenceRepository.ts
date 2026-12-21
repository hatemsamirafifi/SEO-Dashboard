/**
 * Governed Local Storage Repository for Native KD Retained Records.
 *
 * Uses the existing project R2 cache (`r2-cache.ts`, with strict in-memory
 * isolation only for hermetic unit tests where no R2 binding exists).
 * Enforces org/project/market/language scoping, policy-based persistence gates,
 * revocation, and hard expiration before display. The governed v2 market
 * cache methods add provider-sharing gates, tamper-evident envelopes, tenant
 * authorization, credential isolation, and non-destructive legacy fallback.
 */
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  deleteCached,
  getCached,
  hasR2Binding,
  setCached,
} from "@/server/lib/r2-cache";
import {
  isRetainedRecordUsable,
  nativeKdRetainedRecordSchema,
  type NativeKdRetainedRecord,
  RETENTION_POLICY_TTL_SECONDS,
} from "@/server/lib/keyword-difficulty/native-kd-governance";
import {
  buildGovernedMarketCacheStorageKey,
  createMarketKdCacheEnvelope,
  marketKdCacheEnvelopeSchema,
  resolveMarketKdProviderSharingGate,
  validateMarketKdCacheEnvelope,
  type MarketKdAuthorizationIdentity,
  type MarketKdCredentialSource,
  type MarketKdEvidenceIdentity,
  type MarketKdStorageScope,
} from "@/server/lib/keyword-difficulty/market-level-cache-policy";
import { normalizeNativeKdText } from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";

const INDEX_TTL_SECONDS = 30 * 86_400;
const testMemoryStore = new Map<
  string,
  { data: unknown; expiresAtMs: number }
>();

const nativeKdScopeSchema = z.object({
  organizationId: z.string(),
  projectId: z.string(),
  locationCode: z.union([z.literal(2818), z.literal(2682)]),
  languageCode: z.enum(["ar", "en"]),
  keyword: z.string(),
});

export type NativeKdScopeInput = z.infer<typeof nativeKdScopeSchema>;

const scopeIndexSchema = z.object({ scopes: z.array(nativeKdScopeSchema) });

function parseScopeList(raw: unknown): NativeKdScopeInput[] {
  const parsed = scopeIndexSchema.safeParse(raw);
  return parsed.success ? parsed.data.scopes : [];
}

export type NativeKdLookupResult =
  | { status: "fresh"; record: NativeKdRetainedRecord }
  | { status: "expired" | "revoked" | "missing"; record: null };

export function buildNativeKdNormalizedScopeKey(
  input: Pick<NativeKdScopeInput, "locationCode" | "languageCode" | "keyword">,
): string {
  return `${input.locationCode}:${input.languageCode}:${normalizeNativeKdText(input.keyword)}`;
}

function keywordDigest(normalizedScopeKey: string): string {
  const digest = createHash("sha256").update(normalizedScopeKey).digest("hex");
  return digest.slice(0, 32);
}

function recordKey(scope: NativeKdScopeInput): string {
  return `native-kd:v2:org=${scope.organizationId}:proj=${scope.projectId}:scope=${keywordDigest(buildNativeKdNormalizedScopeKey(scope))}`;
}

function indexKey(organizationId: string, projectId: string): string {
  return `native-kd:v2:index:org=${organizationId}:proj=${projectId}`;
}

async function readStore(key: string): Promise<unknown> {
  if (hasR2Binding()) return getCached(key);
  const entry = testMemoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    testMemoryStore.delete(key);
    return null;
  }
  return entry.data;
}

async function writeStore(key: string, data: unknown, ttl: number) {
  if (hasR2Binding()) return setCached(key, data, ttl);
  testMemoryStore.set(key, { data, expiresAtMs: Date.now() + ttl * 1000 });
}

async function removeStore(key: string): Promise<void> {
  if (hasR2Binding()) return deleteCached(key);
  testMemoryStore.delete(key);
}

export function resetNativeKdMemoryStoreForTests(): void {
  testMemoryStore.clear();
}

type MarketKdCacheCoreInput = {
  evidenceIdentity: MarketKdEvidenceIdentity;
  authorization: MarketKdAuthorizationIdentity;
  providers: readonly string[];
  storageScope: MarketKdStorageScope;
  credentialSource?: MarketKdCredentialSource;
};

export type MarketKdCacheWriteInput = MarketKdCacheCoreInput & {
  record: NativeKdRetainedRecord;
  writeLegacyShadow?: boolean;
  now?: Date;
};

export type MarketKdCacheReadInput = MarketKdCacheCoreInput & {
  legacyScope: NativeKdScopeInput;
  allowLegacyFallback?: boolean;
  rollbackToLegacyOnly?: boolean;
  now?: Date;
};

export type MarketKdCacheInvalidateInput = MarketKdCacheReadInput;

type ResolvedMarketCacheScope =
  | { allowed: false }
  | {
      allowed: true;
      effectiveScope: Exclude<MarketKdStorageScope, "prohibited">;
      cacheKey: string;
    };

const MARKET_CACHE_REASONS = {
  gateBlocked: "Provider-sharing gate blocked the market cache operation.",
  notPersistable: "Record not persistable under its retention policy.",
  writeV2Only: "Persisted under the governed market v2 cache.",
  shadowRetained: "Persisted under market v2 cache; legacy shadow retained.",
  shadowSkipped: "Persisted under market v2 cache; legacy shadow skipped.",
  scopeMismatch: "Envelope storage scope does not match the resolved scope.",
  revoked: "Revoked governed market v2 envelope and legacy shadow.",
  purged: "Purged governed market v2 envelope and legacy shadow.",
} as const;

function resolveMarketCacheScope(
  input: MarketKdCacheCoreInput,
): ResolvedMarketCacheScope {
  const gate = resolveMarketKdProviderSharingGate({
    ...input,
    requestedScope: input.storageScope,
  });
  if (!gate.cacheAllowed || gate.effectiveScope === "prohibited")
    return { allowed: false };
  const cacheKey = buildGovernedMarketCacheStorageKey({
    ...input,
    storageScope: gate.effectiveScope,
  });
  return { allowed: true, effectiveScope: gate.effectiveScope, cacheKey };
}

function writeBlocked(evidenceIdentityKey: string, reason: string) {
  return {
    persisted: false,
    storageScope: "prohibited",
    cacheKey: null,
    evidenceIdentityKey,
    reason,
  };
}

function secondsUntil(iso: string, now: Date): number {
  return Math.max(1, Math.ceil((Date.parse(iso) - now.getTime()) / 1000));
}

function freshMarketKdCacheHit(
  source: "market_v2_cache" | "legacy_project_cache",
  storageScope: MarketKdStorageScope,
  key: string | null,
  record: NativeKdRetainedRecord,
) {
  return {
    status: "fresh" as const,
    source,
    storageScope,
    cacheKey: key,
    record,
    rejectionReason: null,
  };
}

export const NativeKdEvidenceRepository = {
  async saveRecord(recordInput: NativeKdRetainedRecord): Promise<{
    persisted: boolean;
    reason: string;
  }> {
    const parsed = nativeKdRetainedRecordSchema.parse(recordInput);
    const ttlSeconds = RETENTION_POLICY_TTL_SECONDS[parsed.retentionPolicyId];
    if (ttlSeconds <= 0)
      return {
        persisted: false,
        reason: `Policy "${parsed.retentionPolicyId}" forbids persistent storage; returned request-scoped only.`,
      };
    if (
      !isRetainedRecordUsable(parsed, {
        organizationId: parsed.organizationId,
        projectId: parsed.projectId,
      }).usable
    )
      return {
        persisted: false,
        reason: `Record not usable for persistence.`,
      };
    const scope: NativeKdScopeInput = {
      organizationId: parsed.organizationId,
      projectId: parsed.projectId,
      locationCode: parsed.locationCode,
      languageCode: parsed.languageCode,
      keyword: parsed.keyword,
    };
    const expiresInSeconds = Math.ceil(
      (Date.parse(parsed.expiresAt) - Date.now()) / 1000,
    );
    const remainingTtl = Math.max(1, Math.min(ttlSeconds, expiresInSeconds));
    await writeStore(recordKey(scope), parsed, remainingTtl);
    const idxKey = indexKey(parsed.organizationId, parsed.projectId);
    const prev = parseScopeList(await readStore(idxKey));
    const targetNorm = buildNativeKdNormalizedScopeKey(scope);
    const next = [
      scope,
      ...prev.filter((s) => buildNativeKdNormalizedScopeKey(s) !== targetNorm),
    ].slice(0, 200);
    await writeStore(idxKey, { scopes: next }, INDEX_TTL_SECONDS);
    const reason = `Retained under ${parsed.retentionPolicyId}.`;
    return { persisted: true, reason };
  },

  async getRecord(
    scope: NativeKdScopeInput,
    now = new Date(),
  ): Promise<NativeKdLookupResult> {
    const raw = await readStore(recordKey(scope));
    if (!raw) return { status: "missing", record: null };
    const parsed = nativeKdRetainedRecordSchema.safeParse(raw);
    if (!parsed.success) return { status: "missing", record: null };
    const check = isRetainedRecordUsable(parsed.data, {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      now,
    });
    if (!check.usable) {
      const status =
        check.reason === "revoked" || check.reason === "expired"
          ? check.reason
          : "missing";
      return { status, record: null };
    }
    return { status: "fresh", record: parsed.data };
  },

  async listProjectRecords(input: {
    organizationId: string;
    projectId: string;
    now?: Date;
  }): Promise<NativeKdRetainedRecord[]> {
    const scopes = parseScopeList(
      await readStore(indexKey(input.organizationId, input.projectId)),
    ).filter(
      (s) =>
        s.organizationId === input.organizationId &&
        s.projectId === input.projectId,
    );
    const items: NativeKdRetainedRecord[] = [];
    for (const scope of scopes) {
      const hit = await this.getRecord(scope, input.now);
      if (hit.status === "fresh") items.push(hit.record);
    }
    return items;
  },

  async purgeRecord(scope: NativeKdScopeInput): Promise<void> {
    await removeStore(recordKey(scope));
  },

  async revokeRecord(scope: NativeKdScopeInput): Promise<boolean> {
    const existing = await this.getRecord(scope);
    if (existing.status !== "fresh") return false;
    await writeStore(
      recordKey(scope),
      { ...existing.record, revokedAt: new Date().toISOString() },
      86_400,
    );
    return true;
  },

  async purgeProjectRecords(input: {
    organizationId: string;
    projectId: string;
  }): Promise<number> {
    const idxKey = indexKey(input.organizationId, input.projectId);
    const scopes = parseScopeList(await readStore(idxKey));
    for (const scope of scopes) {
      await removeStore(recordKey(scope));
    }
    await removeStore(idxKey);
    return scopes.length;
  },

  /**
   * Governed v2 write: re-checks the provider-sharing gate, stores a
   * versioned tamper-evident envelope at the governed storage key, and
   * (by default) dual-writes the legacy project shadow record so rollback to
   * the legacy path is non-destructive and zero-downtime.
   */
  async saveMarketCacheRecord(input: MarketKdCacheWriteInput) {
    const identityKey = input.evidenceIdentity.evidenceIdentityKey;
    const governed = resolveMarketCacheScope(input);
    if (!governed.allowed)
      return writeBlocked(identityKey, MARKET_CACHE_REASONS.gateBlocked);
    const usable = isRetainedRecordUsable(input.record, input.authorization);
    if (
      !usable.usable ||
      RETENTION_POLICY_TTL_SECONDS[input.record.retentionPolicyId] <= 0
    )
      return writeBlocked(identityKey, MARKET_CACHE_REASONS.notPersistable);
    const writeOk = (reason: string) => ({
      persisted: true,
      storageScope: governed.effectiveScope,
      cacheKey: governed.cacheKey,
      evidenceIdentityKey: identityKey,
      reason,
    });
    const envelope = createMarketKdCacheEnvelope({
      ...input,
      storageScope: governed.effectiveScope,
    });
    const ttl = secondsUntil(envelope.expiresAt, input.now ?? new Date());
    await writeStore(governed.cacheKey, envelope, ttl);
    if (input.writeLegacyShadow === false)
      return writeOk(MARKET_CACHE_REASONS.writeV2Only);
    const shadow = await this.saveRecord(input.record);
    return writeOk(
      shadow.persisted
        ? MARKET_CACHE_REASONS.shadowRetained
        : MARKET_CACHE_REASONS.shadowSkipped,
    );
  },

  /**
   * Governed v2 read: validates anti-poisoning digests, identity, tenant and
   * credential authorization, revocation, freshness, and the sharing gate
   * before reuse. Tenant-scoped reuse projects the requesting projectId onto a
   * shallow copy (the stored envelope is never mutated). Falls back to the
   * legacy project cache for not-yet-migrated records — never promoting
   * legacy records into `global_shared`.
   */
  async getMarketCacheRecord(input: MarketKdCacheReadInput) {
    const governed = resolveMarketCacheScope(input);
    if (!governed.allowed)
      return {
        status: "rejected",
        source: "none",
        storageScope: "prohibited",
        cacheKey: null,
        record: null,
        rejectionReason: MARKET_CACHE_REASONS.gateBlocked,
      };
    const { cacheKey, effectiveScope } = governed;
    const miss = (
      status: "expired" | "revoked" | "rejected" | "missing",
      source: "market_v2_cache" | "legacy_project_cache" | "none",
      rejectionReason: string | null,
    ) => ({
      status,
      source,
      storageScope: effectiveScope,
      cacheKey,
      record: null,
      rejectionReason,
    });
    const raw =
      input.rollbackToLegacyOnly === true ? null : await readStore(cacheKey);
    if (raw !== null) {
      const now = input.now ?? new Date();
      const validated = validateMarketKdCacheEnvelope(raw, { ...input, now });
      if (!validated.ok || validated.envelope.storageScope !== effectiveScope) {
        const rejectionReason = validated.ok
          ? MARKET_CACHE_REASONS.scopeMismatch
          : validated.rejectionReason;
        return miss("rejected", "market_v2_cache", rejectionReason);
      }
      const envelope = validated.envelope;
      const record =
        envelope.storageScope === "tenant_scoped" &&
        envelope.record.projectId !== input.authorization.projectId
          ? { ...envelope.record, projectId: input.authorization.projectId }
          : envelope.record;
      return freshMarketKdCacheHit(
        "market_v2_cache",
        envelope.storageScope,
        cacheKey,
        record,
      );
    }
    const skipLegacy =
      input.allowLegacyFallback === false || effectiveScope === "global_shared";
    if (skipLegacy) return miss("missing", "none", null);
    const legacy = await this.getRecord(input.legacyScope, input.now);
    if (legacy.status === "fresh")
      return freshMarketKdCacheHit(
        "legacy_project_cache",
        "project_scoped",
        null,
        legacy.record,
      );
    return miss(legacy.status, "none", null);
  },

  /**
   * Clean invalidation: tombstones the governed v2 envelope (reads reject
   * revoked envelopes) and revokes the legacy shadow so neither path can
   * resurrect the evidence.
   */
  async revokeMarketCacheRecord(input: MarketKdCacheInvalidateInput) {
    const governed = resolveMarketCacheScope(input);
    let revokedV2 = false;
    if (governed.allowed) {
      const parsed = marketKdCacheEnvelopeSchema.safeParse(
        await readStore(governed.cacheKey),
      );
      if (parsed.success) {
        if (parsed.data.revokedAt === null) {
          await writeStore(
            governed.cacheKey,
            { ...parsed.data, revokedAt: new Date().toISOString() },
            86_400,
          );
        }
        revokedV2 = true;
      }
    }
    const revokedLegacy = await this.revokeRecord(input.legacyScope);
    return {
      revoked: revokedV2 || revokedLegacy,
      reason: MARKET_CACHE_REASONS.revoked,
    };
  },

  /**
   * Hard removal of the governed v2 envelope plus the legacy shadow — used
   * for clean rollback of the v2 cache layer.
   */
  async purgeMarketCacheRecord(input: MarketKdCacheInvalidateInput) {
    const governed = resolveMarketCacheScope(input);
    if (governed.allowed) await removeStore(governed.cacheKey);
    await this.purgeRecord(input.legacyScope);
    return { purged: true, reason: MARKET_CACHE_REASONS.purged };
  },
};
