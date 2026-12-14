/**
 * Governed Local Storage Repository for Native KD Retained Records.
 *
 * Uses the existing project R2 cache (`r2-cache.ts`, with strict in-memory
 * isolation only for hermetic unit tests where no R2 binding exists).
 * Enforces org/project/market/language scoping, policy-based persistence gates,
 * revocation, and hard expiration before display.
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
import { normalizeNativeKdText } from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";

const INDEX_TTL_SECONDS = 30 * 86_400;
const testMemoryStore = new Map<
  string,
  { data: unknown; expiresAtMs: number }
>();

const scopeIndexSchema = z.object({
  scopes: z.array(
    z.object({
      organizationId: z.string(),
      projectId: z.string(),
      locationCode: z.union([z.literal(2818), z.literal(2682)]),
      languageCode: z.enum(["ar", "en"]),
      keyword: z.string(),
    }),
  ),
});

function parseScopeList(raw: unknown): NativeKdScopeInput[] {
  const parsed = scopeIndexSchema.safeParse(raw);
  return parsed.success ? parsed.data.scopes : [];
}

export type NativeKdScopeInput = {
  organizationId: string;
  projectId: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  keyword: string;
};

export type NativeKdLookupResult =
  | { status: "fresh"; record: NativeKdRetainedRecord }
  | { status: "expired"; record: null }
  | { status: "revoked"; record: null }
  | { status: "missing"; record: null };

export function buildNativeKdNormalizedScopeKey(input: {
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  keyword: string;
}): string {
  return `${input.locationCode}:${input.languageCode}:${normalizeNativeKdText(input.keyword)}`;
}

function keywordDigest(normalizedScopeKey: string): string {
  return createHash("sha256")
    .update(normalizedScopeKey)
    .digest("hex")
    .slice(0, 32);
}

function recordKey(scope: NativeKdScopeInput): string {
  const scopeKey = buildNativeKdNormalizedScopeKey(scope);
  return `native-kd:v2:org=${scope.organizationId}:proj=${scope.projectId}:scope=${keywordDigest(scopeKey)}`;
}

function indexKey(organizationId: string, projectId: string): string {
  return `native-kd:v2:index:org=${organizationId}:proj=${projectId}`;
}

async function readStore(key: string): Promise<unknown> {
  if (hasR2Binding()) {
    return getCached(key);
  }
  const entry = testMemoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    testMemoryStore.delete(key);
    return null;
  }
  return entry.data;
}

async function writeStore(
  key: string,
  data: unknown,
  ttlSeconds: number,
): Promise<void> {
  if (hasR2Binding()) {
    await setCached(key, data, ttlSeconds);
    return;
  }
  testMemoryStore.set(key, {
    data,
    expiresAtMs: Date.now() + ttlSeconds * 1000,
  });
}

async function removeStore(key: string): Promise<void> {
  if (hasR2Binding()) {
    await deleteCached(key);
    return;
  }
  testMemoryStore.delete(key);
}

export function resetNativeKdMemoryStoreForTests(): void {
  testMemoryStore.clear();
}

export const NativeKdEvidenceRepository = {
  async saveRecord(recordInput: NativeKdRetainedRecord): Promise<{
    persisted: boolean;
    reason: string;
  }> {
    const parsed = nativeKdRetainedRecordSchema.parse(recordInput);
    const ttlSeconds = RETENTION_POLICY_TTL_SECONDS[parsed.retentionPolicyId];
    if (ttlSeconds <= 0) {
      return {
        persisted: false,
        reason: `Policy "${parsed.retentionPolicyId}" forbids persistent storage; returned request-scoped only.`,
      };
    }
    const usable = isRetainedRecordUsable(parsed, {
      organizationId: parsed.organizationId,
      projectId: parsed.projectId,
    });
    if (!usable.usable) {
      return {
        persisted: false,
        reason: `Record not usable for persistence (${usable.reason}).`,
      };
    }

    const scope: NativeKdScopeInput = {
      organizationId: parsed.organizationId,
      projectId: parsed.projectId,
      locationCode: parsed.locationCode,
      languageCode: parsed.languageCode,
      keyword: parsed.keyword,
    };
    const key = recordKey(scope);
    const remainingTtl = Math.max(
      1,
      Math.min(
        ttlSeconds,
        Math.ceil((Date.parse(parsed.expiresAt) - Date.now()) / 1000),
      ),
    );
    await writeStore(key, parsed, remainingTtl);

    const idxKey = indexKey(parsed.organizationId, parsed.projectId);
    const prev = parseScopeList(await readStore(idxKey));
    const targetNorm = buildNativeKdNormalizedScopeKey(scope);
    const next = [
      scope,
      ...prev.filter((s) => buildNativeKdNormalizedScopeKey(s) !== targetNorm),
    ].slice(0, 200);
    await writeStore(idxKey, { scopes: next }, INDEX_TTL_SECONDS);

    return {
      persisted: true,
      reason: `Retained under ${parsed.retentionPolicyId}.`,
    };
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
      return {
        status:
          check.reason === "revoked"
            ? "revoked"
            : check.reason === "expired"
              ? "expired"
              : "missing",
        record: null,
      };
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
    );
    const items: NativeKdRetainedRecord[] = [];
    for (const scope of scopes) {
      if (
        scope.organizationId !== input.organizationId ||
        scope.projectId !== input.projectId
      ) {
        continue;
      }
      const hit = await this.getRecord(scope, input.now);
      if (hit.status === "fresh") {
        items.push(hit.record);
      }
    }
    return items;
  },

  async purgeRecord(scope: NativeKdScopeInput): Promise<void> {
    await removeStore(recordKey(scope));
  },

  async revokeRecord(scope: NativeKdScopeInput): Promise<boolean> {
    const existing = await this.getRecord(scope);
    if (existing.status !== "fresh") return false;
    const revoked: NativeKdRetainedRecord = {
      ...existing.record,
      revokedAt: new Date().toISOString(),
    };
    await writeStore(recordKey(scope), revoked, 86_400);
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
};
