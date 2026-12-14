/* eslint-disable eslint/max-lines */
/**
 * Phase 3B Part 2 — LOCAL-ONLY Mangools evidence retention safety engine.
 *
 * Scope guard: the ONLY authorized Mangools evidence namespaces are the
 * bounded SERP evidence envelopes (`mangools:serp-evidence:v1:*`) and the
 * normalized KD envelopes (`mangools:kd:*`). Both bare cache keys and their
 * `dataforseo-cache/`-prefixed R2 storage keys are recognized. Every other
 * namespace (`seo:*`, `serper:*`, `google-ads-keyword-planner:*`,
 * `ai-models:*`, `dashboard:*`, `relevance:*`, `selective:*`,
 * `mangools:telemetry:*`, `mangools:quotas:*`, `mangools:compkw:*`,
 * `mangools:gap:*`, `mangools:linkminer:*`, `mangools:siteprofiler:*`,
 * `intelligence-runs/*`, `site-audit/*`, ...) is strictly skipped and never
 * proposed for mutation.
 *
 * Expiry policy: recomputed from ORIGINAL fetch timestamps against the
 * documented 24-hour cache window (`MANGOOLS_EVIDENCE_TTL_SECONDS`) — never
 * blindly from legacy 30-day stored `expiresAt` values or R2 soft-TTL custom
 * metadata, which stay report-only (`legacyTtlDetected`).
 *
 * This module performs no I/O of its own: mutations are only ever executed in
 * `applyMangoolsRetentionPlan` against a caller-injected LOCAL storage
 * adapter, behind the explicit `{ dryRun: false, confirmLocalMutation: true }`
 * guard. Remote R2 and Cloudflare lifecycle rules are structurally unreachable
 * from this file.
 */
import { createHash } from "node:crypto";
import {
  computeEffectiveEvidenceExpiryMs,
  computeEvidenceIntegrityHash,
  type CachedIntelligenceEnvelope,
} from "./cache";
import { MANGOOLS_EVIDENCE_TTL_SECONDS } from "./credits";
import type { MangoolsSerpEvidenceEnvelopeV1 } from "./types";

/** R2 storage namespace wrapping bare cache keys (see `src/server/lib/r2-cache.ts`). */
export const MANGOOLS_R2_KEY_PREFIX = "dataforseo-cache/";
/** Bounded structured SERP evidence namespace (bare key form). */
export const MANGOOLS_SERP_EVIDENCE_PREFIX = "mangools:serp-evidence:v1:";
/** Normalized KD envelope namespace (may duplicate `snapshot.competitorMetrics`). */
export const MANGOOLS_KD_PREFIX = "mangools:kd:";
const EVIDENCE_MAX_AGE_MS = MANGOOLS_EVIDENCE_TTL_SECONDS * 1000;

export type MangoolsRetentionNamespace = "serp_evidence" | "kd";

export type MangoolsRetentionAction =
  | "delete_expired_serp_evidence"
  | "strip_expired_kd_competitor_metrics";

export type MangoolsActiveStatus =
  | "active_within_24h_no_action"
  | "active_within_24h_legacy_ttl_detected";

export type MangoolsRetentionObject = {
  key: string;
  rawJson: string;
  customMetadataExpiresAt?: string | null;
};

export type MangoolsRetentionMutation = {
  key: string;
  namespace: MangoolsRetentionNamespace;
  action: MangoolsRetentionAction;
  reason: string;
  organizationId: string | null;
  projectId: string | null;
  accountFingerprint: string | null;
  contentSha256: string;
  integrityHashValid: boolean | null;
  fetchTimestamp: string | null;
  storedExpiresAt: string | null;
  effectiveExpiresAt: string | null;
  ageHours: number | null;
  legacyTtlDetected: boolean;
  preservedKd: number | null;
  preservedCreditsConsumed: number | null;
  originalCompetitorMetricsCount: number | null;
  proposedUpdatedJson: string | null;
};

export type MangoolsActiveItem = {
  key: string;
  namespace: MangoolsRetentionNamespace;
  status: MangoolsActiveStatus;
  fetchTimestamp: string | null;
  storedExpiresAt: string | null;
  /** Always `fetchTimestamp + 24h` under the un-extended retention policy. */
  effectiveExpiresAt: string | null;
  hoursUntilEffectiveExpiry: number | null;
};

export type MangoolsAlreadyCleanItem = {
  key: string;
  namespace: MangoolsRetentionNamespace;
  status: "already_cleaned_no_action";
};

export type MangoolsParseErrorItem = { key: string; reason: string };

export type MangoolsRetentionPlan = {
  /** The engine's default posture: plan only, never mutate. */
  dryRunDefault: true;
  evaluatedAt: string;
  totalScanned: number;
  authorizedInspectedCount: number;
  skippedUnrelatedCount: number;
  skippedUnrelatedByPrefix: Record<string, number>;
  proposedMutations: MangoolsRetentionMutation[];
  activeItems: MangoolsActiveItem[];
  alreadyCleanItems: MangoolsAlreadyCleanItem[];
  parseErrorItems: MangoolsParseErrorItem[];
};

/** LOCAL-only storage seam; a remote adapter must never be passed here. */
export type MangoolsRetentionStorageAdapter = {
  read?(key: string): Promise<MangoolsRetentionObject | null>;
  delete(key: string): Promise<void>;
  put(
    key: string,
    json: string,
    meta: { customMetadataExpiresAt: string | null },
  ): Promise<void>;
};

export type MangoolsRetentionApplyReport = {
  mode: "dry_run" | "local_apply";
  mutationsApplied: number;
  deletedKeys: string[];
  rewrittenKeys: string[];
  skippedChangedKeys: string[];
  skippedScopeMismatchKeys: string[];
  skippedNotExpiredKeys: string[];
  unrelatedKeysLeftUntouched: number;
};

type KdSnapshotShape = {
  fetchedAt?: string;
  updatedAt?: string | null;
  keywordDifficulty?: number | null;
  serpCreatedAt?: string | null;
  evidenceReference?: string | null;
  competitorMetrics?: unknown;
} & Record<string, unknown>;

type KdEnvelopeShape = Partial<CachedIntelligenceEnvelope<KdSnapshotShape>> & {
  competitorMetrics?: unknown;
  metricValues?: Record<string, unknown>;
};

/** Remove the R2 storage namespace from a raw R2 object key. */
function stripR2KeyPrefix(key: string): string {
  return key.startsWith(MANGOOLS_R2_KEY_PREFIX)
    ? key.slice(MANGOOLS_R2_KEY_PREFIX.length)
    : key;
}

export function isAuthorizedMangoolsEvidenceKey(key: string): boolean {
  const bare = stripR2KeyPrefix(key);
  return (
    bare.startsWith(MANGOOLS_SERP_EVIDENCE_PREFIX) ||
    bare.startsWith(MANGOOLS_KD_PREFIX)
  );
}

function resolveAuthorizedNamespace(
  key: string,
): MangoolsRetentionNamespace | null {
  const bare = stripR2KeyPrefix(key);
  if (bare.startsWith(MANGOOLS_SERP_EVIDENCE_PREFIX)) return "serp_evidence";
  if (bare.startsWith(MANGOOLS_KD_PREFIX)) return "kd";
  return null;
}

/**
 * Derive a stable unrelated-prefix bucket (e.g. `seo:serp:*`,
 * `mangools:telemetry:*`, `site-audit/*`) for grouped skip reporting.
 */
function deriveUnrelatedPrefix(key: string): string {
  const bare = stripR2KeyPrefix(key);
  const colonIndex = bare.indexOf(":");
  const slashIndex = bare.indexOf("/");
  if (slashIndex !== -1 && (colonIndex === -1 || slashIndex < colonIndex)) {
    return `${bare.slice(0, slashIndex)}/*`;
  }
  if (colonIndex === -1) return `${bare}/*`;
  const segments = bare.split(":");
  // Keep the first two colon segments stable in the report (never key data).
  const head =
    segments.length === 2 ? segments[0] : `${segments[0]}:${segments[1]}`;
  return `${head}:*`;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (typeof iso !== "string") return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function roundMinutesToHours(ms: number | null): number | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return Math.round((ms / 3_600_000) * 100) / 100;
}

/** `true` when a stored/R2 expiresAt outlives the authorized 24h window. */
function isLegacyTtlBeyond24h(
  fetchMs: number | null,
  storedMs: number | null,
): boolean {
  return (
    fetchMs !== null &&
    storedMs !== null &&
    storedMs - fetchMs > EVIDENCE_MAX_AGE_MS
  );
}

/**
 * Duplicated metrics candidates must be object records; anything else is
 * treated as "not duplicated" instead of being trusted and stripped.
 */
function findDuplicatedCompetitorMetricsCount(...candidates: Array<unknown>) {
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length > 0)
      return candidate.length;
  }
  return null;
}

function computeRawSha256(rawJson: string): string {
  return createHash("sha256").update(rawJson, "utf8").digest("hex");
}

function readOptionalScopeString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function extractEnvelopeScope(parsed: Record<string, unknown>): {
  organizationId: string | null;
  projectId: string | null;
  accountFingerprint: string | null;
} {
  return {
    organizationId: readOptionalScopeString(parsed.organizationId),
    projectId: readOptionalScopeString(parsed.projectId),
    accountFingerprint: readOptionalScopeString(parsed.accountFingerprint),
  };
}

function verifySerpEnvelopeIntegrity(
  parsed: Record<string, unknown>,
): boolean | null {
  if (typeof parsed.integrityHash !== "string") return null;
  const { integrityHash, ...rest } = parsed as MangoolsSerpEvidenceEnvelopeV1;
  return (
    computeEvidenceIntegrityHash(
      rest as Omit<MangoolsSerpEvidenceEnvelopeV1, "integrityHash">,
    ) === integrityHash
  );
}

function isObjectExpiredAt(
  namespace: MangoolsRetentionNamespace,
  object: MangoolsRetentionObject,
  parsed: Record<string, unknown>,
  nowMs: number,
): boolean {
  if (namespace === "serp_evidence") {
    const envelope = parsed as Partial<MangoolsSerpEvidenceEnvelopeV1> &
      Record<string, unknown>;
    const fetchTimestamp =
      typeof envelope.fetchTimestamp === "string"
        ? envelope.fetchTimestamp
        : null;
    const storedExpiresAt =
      typeof envelope.expiresAt === "string"
        ? envelope.expiresAt
        : (object.customMetadataExpiresAt ?? null);
    const effectiveExpiresMs =
      fetchTimestamp === null
        ? null
        : computeEffectiveEvidenceExpiryMs({
            fetchTimestamp,
            expiresAt: storedExpiresAt ?? "",
          });
    return effectiveExpiresMs === null || effectiveExpiresMs <= nowMs;
  }
  const envelope = parsed as KdEnvelopeShape;
  const snapshot: KdSnapshotShape = isObjectLike(envelope.snapshot)
    ? envelope.snapshot
    : {};
  const fetchTimestamp: string | null =
    typeof envelope.fetchedAt === "string"
      ? envelope.fetchedAt
      : (snapshot.fetchedAt ?? snapshot.updatedAt ?? null);
  const fetchMs = parseIsoMs(fetchTimestamp);
  const effectiveExpiresMs =
    fetchMs === null ? null : fetchMs + EVIDENCE_MAX_AGE_MS;
  return effectiveExpiresMs === null || effectiveExpiresMs <= nowMs;
}

function planSerpEvidenceObject(
  plan: MangoolsRetentionPlan,
  object: MangoolsRetentionObject,
  parsed: Record<string, unknown>,
  nowMs: number,
): void {
  const envelope = parsed as Partial<MangoolsSerpEvidenceEnvelopeV1> &
    Record<string, unknown>;
  const scope = extractEnvelopeScope(parsed);
  const fetchTimestamp =
    typeof envelope.fetchTimestamp === "string"
      ? envelope.fetchTimestamp
      : null;
  const fetchMs = parseIsoMs(fetchTimestamp);
  const storedExpiresAt =
    typeof envelope.expiresAt === "string"
      ? envelope.expiresAt
      : (object.customMetadataExpiresAt ?? null);
  const storedExpiresMs = parseIsoMs(storedExpiresAt);
  const effectiveExpiresMs =
    fetchTimestamp === null
      ? null
      : computeEffectiveEvidenceExpiryMs({
          fetchTimestamp,
          expiresAt: storedExpiresAt ?? "",
        });
  const legacyTtlDetected = isLegacyTtlBeyond24h(fetchMs, storedExpiresMs);
  if (effectiveExpiresMs === null || effectiveExpiresMs <= nowMs) {
    plan.proposedMutations.push({
      key: object.key,
      namespace: "serp_evidence",
      action: "delete_expired_serp_evidence",
      reason:
        effectiveExpiresMs === null
          ? "serp evidence fetch/expires timestamps unusable under the 24h policy cap"
          : "serp evidence expired at the 24h policy cap recomputed from fetchTimestamp",
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      accountFingerprint: scope.accountFingerprint,
      contentSha256: computeRawSha256(object.rawJson),
      integrityHashValid: verifySerpEnvelopeIntegrity(parsed),
      fetchTimestamp,
      storedExpiresAt,
      effectiveExpiresAt:
        effectiveExpiresMs === null
          ? null
          : new Date(effectiveExpiresMs).toISOString(),
      ageHours: roundMinutesToHours(fetchMs === null ? null : nowMs - fetchMs),
      legacyTtlDetected,
      preservedKd:
        typeof envelope.originalProviderKd === "number"
          ? envelope.originalProviderKd
          : null,
      preservedCreditsConsumed: null,
      originalCompetitorMetricsCount: null,
      proposedUpdatedJson: null,
    });
    return;
  }
  plan.activeItems.push({
    key: object.key,
    namespace: "serp_evidence",
    status: legacyTtlDetected
      ? "active_within_24h_legacy_ttl_detected"
      : "active_within_24h_no_action",
    fetchTimestamp,
    storedExpiresAt,
    effectiveExpiresAt: new Date(effectiveExpiresMs).toISOString(),
    hoursUntilEffectiveExpiry: roundMinutesToHours(effectiveExpiresMs - nowMs),
  });
}

/** Preserve every original envelope field; only strip the duplicated metrics. */
function buildStrippedKdJson(
  parsed: Record<string, unknown>,
  nowIso: string,
  originalCompetitorMetricsCount: number,
): string {
  const clone = structuredClone(parsed);
  const snapshot: Record<string, unknown> = isObjectLike(clone.snapshot)
    ? clone.snapshot
    : (clone.snapshot = {});
  const metricValues: Record<string, unknown> = isObjectLike(clone.metricValues)
    ? clone.metricValues
    : (clone.metricValues = {});
  snapshot.competitorMetrics = [];
  metricValues.competitorsCount = 0;
  clone.competitorMetricsRetentionStatus = "stripped_after_24h";
  clone.competitorMetricsStrippedAt = nowIso;
  clone.competitorMetricsOriginalCount = originalCompetitorMetricsCount;
  return JSON.stringify(clone, null, 2);
}

function planKdEnvelopeObject(
  plan: MangoolsRetentionPlan,
  object: MangoolsRetentionObject,
  parsed: Record<string, unknown>,
  nowMs: number,
  nowIso: string,
): void {
  const envelope = parsed as KdEnvelopeShape;
  const snapshot: KdSnapshotShape = isObjectLike(envelope.snapshot)
    ? envelope.snapshot
    : {};
  const fetchTimestamp: string | null =
    typeof envelope.fetchedAt === "string"
      ? envelope.fetchedAt
      : (snapshot.fetchedAt ?? snapshot.updatedAt ?? null);
  const fetchMs = parseIsoMs(fetchTimestamp);
  const effectiveExpiresMs =
    fetchMs === null ? null : fetchMs + EVIDENCE_MAX_AGE_MS;
  const storedExpiresAt =
    typeof envelope.expiresAt === "string"
      ? envelope.expiresAt
      : (object.customMetadataExpiresAt ?? null);
  const storedExpiresMs = parseIsoMs(storedExpiresAt);
  const legacyTtlDetected = isLegacyTtlBeyond24h(fetchMs, storedExpiresMs);
  const metricsCount = findDuplicatedCompetitorMetricsCount(
    snapshot.competitorMetrics,
    envelope.competitorMetrics,
  );
  if (effectiveExpiresMs !== null && effectiveExpiresMs > nowMs) {
    plan.activeItems.push({
      key: object.key,
      namespace: "kd",
      status: "active_within_24h_no_action",
      fetchTimestamp,
      storedExpiresAt,
      effectiveExpiresAt: new Date(effectiveExpiresMs).toISOString(),
      hoursUntilEffectiveExpiry: roundMinutesToHours(
        effectiveExpiresMs - nowMs,
      ),
    });
    return;
  }
  if (metricsCount !== null && metricsCount > 0) {
    const scope = extractEnvelopeScope(parsed);
    const metricValues = isObjectLike(envelope.metricValues)
      ? envelope.metricValues
      : {};
    plan.proposedMutations.push({
      key: object.key,
      namespace: "kd",
      action: "strip_expired_kd_competitor_metrics",
      reason:
        "expired KD envelope still duplicates competitorMetrics from SERP evidence; strip after the 24h window while preserving the normalized KD",
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      accountFingerprint: scope.accountFingerprint,
      contentSha256: computeRawSha256(object.rawJson),
      integrityHashValid: null,
      fetchTimestamp,
      storedExpiresAt,
      effectiveExpiresAt:
        effectiveExpiresMs === null
          ? null
          : new Date(effectiveExpiresMs).toISOString(),
      ageHours: roundMinutesToHours(fetchMs === null ? null : nowMs - fetchMs),
      legacyTtlDetected,
      preservedKd:
        typeof metricValues.kd === "number"
          ? metricValues.kd
          : typeof snapshot.keywordDifficulty === "number"
            ? snapshot.keywordDifficulty
            : null,
      preservedCreditsConsumed:
        typeof envelope.creditsConsumed === "number"
          ? envelope.creditsConsumed
          : null,
      originalCompetitorMetricsCount: metricsCount,
      proposedUpdatedJson: buildStrippedKdJson(parsed, nowIso, metricsCount),
    });
    return;
  }
  plan.alreadyCleanItems.push({
    key: object.key,
    namespace: "kd",
    status: "already_cleaned_no_action",
  });
}

/**
 * Plan Mangools evidence retention maintenance from raw storage objects.
 * PURE function over the input: planning never mutates or deletes anything.
 */
export function planMangoolsRetentionMaintenance(
  objects: Array<MangoolsRetentionObject>,
  options: { now?: Date } = {},
): MangoolsRetentionPlan {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const plan: MangoolsRetentionPlan = {
    dryRunDefault: true,
    evaluatedAt: nowIso,
    totalScanned: objects.length,
    authorizedInspectedCount: 0,
    skippedUnrelatedCount: 0,
    skippedUnrelatedByPrefix: {},
    proposedMutations: [],
    activeItems: [],
    alreadyCleanItems: [],
    parseErrorItems: [],
  };
  for (const object of objects) {
    const namespace = resolveAuthorizedNamespace(object.key);
    if (namespace === null) {
      plan.skippedUnrelatedCount += 1;
      const prefix = deriveUnrelatedPrefix(object.key);
      plan.skippedUnrelatedByPrefix[prefix] =
        (plan.skippedUnrelatedByPrefix[prefix] ?? 0) + 1;
      continue;
    }
    plan.authorizedInspectedCount += 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(object.rawJson) as unknown;
    } catch {
      plan.parseErrorItems.push({
        key: object.key,
        reason: "rawJson is not parseable JSON",
      });
      continue;
    }
    if (!isObjectLike(parsed)) {
      plan.parseErrorItems.push({
        key: object.key,
        reason: "rawJson is not a JSON object envelope",
      });
      continue;
    }
    if (namespace === "serp_evidence") {
      planSerpEvidenceObject(plan, object, parsed, nowMs);
    } else {
      planKdEnvelopeObject(plan, object, parsed, nowMs, nowIso);
    }
  }
  return plan;
}

/**
 * Execute a plan against a LOCAL storage adapter only.
 *
 * Default (`dryRun` omitted) is a no-op dry-run report: nothing is written.
 * Real mutations require BOTH explicit flags (`dryRun: false` AND
 * `confirmLocalMutation: true`) and throw otherwise. Even with the guard, a
 * mutation is refused unless the key itself is an authorized Mangools evidence
 * key, so a hand-crafted plan can never touch unrelated namespaces.
 */
function scopeMatchesMutation(
  mutation: MangoolsRetentionMutation,
  expectedScope?: {
    organizationId?: string;
    projectId?: string;
    accountFingerprint?: string;
  },
): boolean {
  if (!expectedScope) return true;
  if (
    expectedScope.organizationId !== undefined &&
    mutation.organizationId !== expectedScope.organizationId
  ) {
    return false;
  }
  if (
    expectedScope.projectId !== undefined &&
    mutation.projectId !== expectedScope.projectId
  ) {
    return false;
  }
  if (
    expectedScope.accountFingerprint !== undefined &&
    mutation.accountFingerprint !== expectedScope.accountFingerprint
  ) {
    return false;
  }
  return true;
}

export async function applyMangoolsRetentionPlan(
  plan: MangoolsRetentionPlan,
  storage: MangoolsRetentionStorageAdapter,
  options: {
    dryRun?: boolean;
    confirmLocalMutation?: boolean;
    expectedScope?: {
      organizationId?: string;
      projectId?: string;
      accountFingerprint?: string;
    };
    allowedKeys?: readonly string[];
    now?: Date;
  } = {},
): Promise<MangoolsRetentionApplyReport> {
  const dryRun = options.dryRun ?? true;
  if (dryRun) {
    return {
      mode: "dry_run",
      mutationsApplied: 0,
      deletedKeys: [],
      rewrittenKeys: [],
      skippedChangedKeys: [],
      skippedScopeMismatchKeys: [],
      skippedNotExpiredKeys: [],
      unrelatedKeysLeftUntouched: plan.skippedUnrelatedCount,
    };
  }
  if (options.confirmLocalMutation !== true) {
    throw new Error(
      "Local Mangools retention mutation refused: real application requires the explicit guard { dryRun: false, confirmLocalMutation: true } plus a local-only storage adapter. Remote R2 is never touched.",
    );
  }
  const allowlist = options.allowedKeys ? new Set(options.allowedKeys) : null;
  const nowMs = (options.now ?? new Date()).getTime();
  const deletedKeys: string[] = [];
  const rewrittenKeys: string[] = [];
  const skippedChangedKeys: string[] = [];
  const skippedScopeMismatchKeys: string[] = [];
  const skippedNotExpiredKeys: string[] = [];
  for (const mutation of plan.proposedMutations) {
    if (!isAuthorizedMangoolsEvidenceKey(mutation.key)) {
      throw new Error(
        `Retention mutation refused for non-authorized key: ${mutation.key}`,
      );
    }
    if (allowlist !== null && !allowlist.has(mutation.key)) {
      throw new Error(
        `Retention mutation refused for key outside exact allowlist: ${mutation.key}`,
      );
    }
    if (!scopeMatchesMutation(mutation, options.expectedScope)) {
      skippedScopeMismatchKeys.push(mutation.key);
      continue;
    }
    if (typeof storage.read === "function") {
      const liveObject = await storage.read(mutation.key);
      if (
        liveObject === null ||
        computeRawSha256(liveObject.rawJson) !== mutation.contentSha256
      ) {
        skippedChangedKeys.push(mutation.key);
        continue;
      }
      let liveParsed: unknown;
      try {
        liveParsed = JSON.parse(liveObject.rawJson) as unknown;
      } catch {
        skippedChangedKeys.push(mutation.key);
        continue;
      }
      if (!isObjectLike(liveParsed)) {
        skippedChangedKeys.push(mutation.key);
        continue;
      }
      if (
        options.expectedScope &&
        !scopeMatchesMutation(
          {
            ...mutation,
            ...extractEnvelopeScope(liveParsed),
          },
          options.expectedScope,
        )
      ) {
        skippedScopeMismatchKeys.push(mutation.key);
        continue;
      }
      if (
        !isObjectExpiredAt(mutation.namespace, liveObject, liveParsed, nowMs)
      ) {
        skippedNotExpiredKeys.push(mutation.key);
        continue;
      }
    } else if (
      mutation.effectiveExpiresAt !== null &&
      Date.parse(mutation.effectiveExpiresAt) > nowMs
    ) {
      skippedNotExpiredKeys.push(mutation.key);
      continue;
    }
    if (mutation.action === "delete_expired_serp_evidence") {
      await storage.delete(mutation.key);
      deletedKeys.push(mutation.key);
      continue;
    }
    if (
      mutation.action === "strip_expired_kd_competitor_metrics" &&
      mutation.proposedUpdatedJson !== null
    ) {
      await storage.put(mutation.key, mutation.proposedUpdatedJson, {
        customMetadataExpiresAt: mutation.storedExpiresAt,
      });
      rewrittenKeys.push(mutation.key);
    }
  }
  return {
    mode: "local_apply",
    mutationsApplied: deletedKeys.length + rewrittenKeys.length,
    deletedKeys,
    rewrittenKeys,
    skippedChangedKeys,
    skippedScopeMismatchKeys,
    skippedNotExpiredKeys,
    unrelatedKeysLeftUntouched: plan.skippedUnrelatedCount,
  };
}
